import type { DateSelectArg, DatesSetArg, EventClickArg, EventContentArg, EventDropArg, EventInput } from '@fullcalendar/core';
import deLocale from '@fullcalendar/core/locales/de';
import interactionPlugin, { type EventResizeDoneArg } from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import FullCalendar from '@fullcalendar/react';
import timeGridPlugin from '@fullcalendar/timegrid';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Lock, Play, Plus, Square, Trash2, X } from 'lucide-react';
import { Link } from 'react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, hrs, localISODate, toLocalInput, typeLabel, type Absence, type Entry, type Holiday, type Me, type Project, type Service, type Settings, type User } from '../api';
import { Card, ErrorMsg, Field, formData, post, useApiMutation, useToast } from '../ui';

/* ---------- Helfer ---------- */
const hue = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const hoursOf = (e: Pick<Entry, 'startedAt' | 'endedAt'>, now: number) => ((e.endedAt ? new Date(e.endedAt).getTime() : now) - new Date(e.startedAt).getTime()) / 3_600_000;
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};
const nextDay = (iso: string) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + 1); return localISODate(d); };
const LAST_PROJECT = 'pause-zeit:last-project';
const TIP_KEY = 'pause-zeit:tip-dismissed';
/** ISO-Kalenderwoche */
const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
};
const remember = (k: string) => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } };
const store = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignorieren */ } };

function ProjectSelect({ projects, value, onChange, name = 'projectId', defaultValue = '' }: { projects: Project[]; value?: string; onChange?: (v: string) => void; name?: string; defaultValue?: string }) {
  const grouped = Object.groupBy(projects.filter((p) => p.active || p.id === value || p.id === defaultValue), (p) => p.customerName);
  return (
    <select name={name} required {...(onChange ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue })}>
      <option value="" disabled>Projekt wählen …</option>
      {Object.entries(grouped).map(([c, ps]) => (
        <optgroup key={c} label={c}>{ps!.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? '' : ' (archiviert)'}</option>)}</optgroup>
      ))}
    </select>
  );
}

function ServiceSelect({ services, required, value, onChange, defaultValue = '', name = 'serviceId' }: { services: Service[]; required?: boolean; value?: string; onChange?: (v: string) => void; defaultValue?: string; name?: string }) {
  return (
    <select name={name} required={required} {...(onChange ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) } : { defaultValue })}>
      <option value="" disabled={required}>{required ? 'Leistung wählen …' : 'Ohne Leistung'}</option>
      {services.filter((s) => s.active || s.id === value || s.id === defaultValue).map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (archiviert)'}</option>)}
    </select>
  );
}

/* ---------- Dialog zum Anlegen/Bearbeiten ---------- */
interface DialogState { entry?: Entry; start: Date; end: Date }

function EntryDialog({ init, projects, services, serviceRequired, onClose, onSave, onDelete, pending, error }: {
  init: DialogState; projects: Project[]; services: Service[]; serviceRequired: boolean; onClose: () => void;
  onSave: (body: Record<string, unknown>) => void; onDelete?: () => void; pending: boolean; error: unknown;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const e = init.entry;
  const lastProject = remember(LAST_PROJECT);
  return (
    <dialog ref={ref} className="modal" onClose={onClose} onClick={(ev) => ev.target === ref.current && onClose()}>
      <form
        className="form"
        onSubmit={(ev) => {
          const f = formData(ev);
          store(LAST_PROJECT, f.projectId!);
          onSave({ projectId: f.projectId, serviceId: f.serviceId || null, description: f.description, startedAt: new Date(f.start!).toISOString(), endedAt: new Date(f.end!).toISOString(), billable: f.billable === 'on' });
        }}
      >
        <h2>{e ? 'Eintrag bearbeiten' : 'Zeit erfassen'}</h2>
        {!projects.some((p) => p.active) && <p className="notice">Es gibt noch keine Projekte. Lege zuerst unter Einstellungen → Kunden &amp; Projekte ein Projekt an.</p>}
        <Field label="Projekt"><ProjectSelect projects={projects} defaultValue={e?.projectId ?? (projects.some((p) => p.id === lastProject && p.active) ? lastProject : '')} /></Field>
        <Field label="Leistung"><ServiceSelect services={services} required={serviceRequired} defaultValue={e?.serviceId ?? ''} /></Field>
        <Field label="Beschreibung"><input name="description" defaultValue={e?.description} placeholder="Woran hast du gearbeitet?" autoFocus /></Field>
        <div className="row">
          <Field label="Beginn"><input name="start" type="datetime-local" required defaultValue={toLocalInput(init.start)} /></Field>
          <Field label="Ende"><input name="end" type="datetime-local" required defaultValue={toLocalInput(init.end)} /></Field>
        </div>
        <label className="check"><input type="checkbox" name="billable" defaultChecked={e?.billable ?? true} /> abrechenbar</label>
        <ErrorMsg error={error} />
        <div className="row">
          {onDelete && <button type="button" className="btn ghost-danger" onClick={() => confirm('Eintrag löschen?') && onDelete()}><Trash2 size={16} /> Löschen</button>}
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button>
          <button className="btn primary" disabled={pending}>Speichern</button>
        </div>
      </form>
    </dialog>
  );
}

/* ---------- Seite ---------- */
export function TimePage({ me }: { me: Me }) {
  const toast = useToast();
  const calRef = useRef<FullCalendar>(null);
  const [now, setNow] = useState(Date.now());
  const [range, setRange] = useState<{ from: Date; to: Date } | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [viewUser, setViewUser] = useState(me.id);
  const [project, setProject] = useState(() => remember(LAST_PROJECT));
  const [service, setService] = useState('');
  const [desc, setDesc] = useState('');
  const isNarrow = typeof window !== 'undefined' && window.innerWidth < 760;
  const [view, setView] = useState<'timeGridWeek' | 'timeGridDay' | 'listWeek'>(isNarrow ? 'timeGridDay' : 'timeGridWeek');
  const [anchor, setAnchor] = useState(new Date());
  const [tipOpen, setTipOpen] = useState(() => remember(TIP_KEY) !== '1');
  const isChef = me.role === 'chef';
  const own = viewUser === me.id;

  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/projects') });
  const services = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/services') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users'), enabled: isChef });
  const running = useQuery({ queryKey: ['running'], queryFn: () => api<Entry | null>('/time/running') });
  const viewState = isChef ? users.data?.find((u) => u.id === viewUser)?.state ?? me.state : me.state;

  const entries = useQuery({
    queryKey: ['entries', viewUser, range?.from.toISOString(), range?.to.toISOString()],
    enabled: !!range,
    queryFn: () => api<Entry[]>(`/time/entries?from=${range!.from.toISOString()}&to=${range!.to.toISOString()}${own ? '' : `&userId=${viewUser}`}`),
  });
  const years = range ? [...new Set([range.from.getFullYear(), range.to.getFullYear()])] : [];
  const holidays = useQuery({
    queryKey: ['holidays', years.join(), viewState, 'cal'],
    enabled: years.length > 0,
    queryFn: async () => (await Promise.all(years.map((y) => api<Holiday[]>(`/holidays?year=${y}&state=${viewState}`)))).flat(),
  });
  const absences = useQuery({
    queryKey: ['team', 'cal', range?.from.toISOString(), range?.to.toISOString()],
    enabled: !!range,
    queryFn: () => api<Absence[]>(`/absences/team?from=${localISODate(range!.from)}&to=${localISODate(range!.to)}`),
  });

  // Sekundentakt nur solange ein Timer läuft; sonst alle 30 s (für "jetzt"-Ende laufender Einträge)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), running.data ? 1000 : 30_000);
    return () => clearInterval(t);
  }, [running.data]);

  const keys = [['running'], ['entries'], ['overtime']];
  const svcRequired = settings.data?.serviceRequired ?? false;
  const start = useApiMutation(() => post('/time/start', { projectId: project, serviceId: service || null, description: desc }), keys, () => { store(LAST_PROJECT, project); setDesc(''); });
  const stop = useApiMutation(() => post('/time/stop'), keys);
  const create = useApiMutation((v: Record<string, unknown>) => post('/time/entries', { ...v, ...(own ? {} : { userId: viewUser }) }), keys, () => setDialog(null));
  const update = useApiMutation((v: { id: string; body: object }) => api(`/time/entries/${v.id}`, { method: 'PATCH', body: v.body }), keys, () => setDialog(null));
  const remove = useApiMutation((id: string) => api(`/time/entries/${id}`, { method: 'DELETE' }), keys, () => setDialog(null));
  const move = useApiMutation((v: { id: string; body: object }) => api(`/time/entries/${v.id}`, { method: 'PATCH', body: v.body }), keys);

  /* Sperr-Logik (identisch zum Server: Chef-Ausnahme nur per Einstellung) */
  const lockDate = settings.data?.effectiveLockedUntil ?? null;
  const bypass = isChef && !!settings.data?.chefBypassLock;
  const isLockedDay = (d: Date) => !!lockDate && !bypass && localISODate(d) <= lockDate;

  /* Tagessummen für die Kopfzeile */
  const dayHours = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of entries.data ?? []) { const k = localISODate(new Date(e.startedAt)); m.set(k, (m.get(k) ?? 0) + hoursOf(e, now)); }
    return m;
  }, [entries.data, now]);
  const rangeTotal = [...dayHours.values()].reduce((a, b) => a + b, 0);

  /* Kalender-Events */
  const events = useMemo<EventInput[]>(() => {
    const list: EventInput[] = [];
    for (const e of entries.data ?? []) {
      const h = hue(e.customerId ?? e.customerName);
      const isRunning = !e.endedAt;
      const startMs = new Date(e.startedAt).getTime();
      list.push({
        id: e.id,
        start: e.startedAt,
        end: isRunning ? new Date(Math.max(now, startMs + 15 * 60_000)).toISOString() : e.endedAt!,
        title: e.projectName,
        editable: !isRunning && !e.locked,
        backgroundColor: `color-mix(in srgb, hsl(${h} 75% 55%) 20%, var(--surface))`,
        borderColor: `hsl(${h} 70% 52%)`,
        textColor: 'var(--text)',
        classNames: [e.locked ? 'locked' : '', isRunning ? 'running' : ''].filter(Boolean),
        extendedProps: { entry: e },
      });
    }
    for (const hd of holidays.data ?? []) {
      list.push({ id: `h-${hd.date}-${hd.name}`, start: `${hd.date}T00:00:00`, end: `${nextDay(hd.date)}T00:00:00`, display: 'background', classNames: ['hol-bg'], extendedProps: { bgLabel: hd.name } });
    }
    for (const a of (absences.data ?? []).filter((x) => x.userId === viewUser)) {
      list.push({ id: `a-${a.id}`, start: `${a.startDate}T00:00:00`, end: `${nextDay(a.endDate)}T00:00:00`, display: 'background', classNames: [`abs-bg-${a.type}`], extendedProps: { bgLabel: `${typeLabel[a.type]}${a.status === 'pending' ? ' (beantragt)' : ''}` } });
    }
    if (lockDate && range && !bypass) {
      const end = nextDay(lockDate);
      if (end > localISODate(range.from)) list.push({ id: 'lock', start: range.from, end: new Date(Math.min(range.to.getTime(), new Date(end + 'T00:00:00').getTime())), display: 'background', classNames: ['lock-bg'] });
    }
    return list;
  }, [entries.data, holidays.data, absences.data, viewUser, lockDate, bypass, range, now]);

  /* Handler */
  const onDatesSet = (a: DatesSetArg) => {
    setAnchor(new Date(a.start.getTime() + 3 * 86_400_000)); // Donnerstag der Woche → Monat/KW wie Clockodo
    setRange((r) => (r && r.from.getTime() === a.start.getTime() && r.to.getTime() === a.end.getTime() ? r : { from: a.start, to: a.end }));
  };
  const onSelect = (s: DateSelectArg) => {
    const end = s.end.getTime() - s.start.getTime() <= 30 * 60_000 ? new Date(s.start.getTime() + 3_600_000) : s.end;
    setDialog({ start: s.start, end });
    calRef.current?.getApi().unselect();
  };
  const onChange = (info: EventDropArg | EventResizeDoneArg) => {
    const ev = info.event;
    move.mutate({ id: ev.id, body: { startedAt: ev.start!.toISOString(), endedAt: ev.end!.toISOString() } }, {
      onError: (err) => { info.revert(); toast((err as Error).message, 'error'); },
    });
  };
  const onEventClick = (c: EventClickArg) => {
    const entry = c.event.extendedProps.entry as Entry | undefined;
    if (!entry || !entry.endedAt) return;
    if (entry.locked) return toast('Dieser Zeitraum ist gesperrt.', 'error');
    setDialog({ entry, start: new Date(entry.startedAt), end: new Date(entry.endedAt) });
  };

  const eventContent = (arg: EventContentArg) => {
    const x = arg.event.extendedProps as { entry?: Entry; bgLabel?: string };
    if (arg.event.display === 'background') return x.bgLabel ? <div className="bg-label">{x.bgLabel}</div> : undefined;
    const e = x.entry;
    if (!e) return undefined;
    if (arg.view.type.startsWith('list'))
      return <span><strong>{e.projectName}</strong> <span className="muted">· {e.customerName}{e.serviceName && ` · ${e.serviceName}`}</span>{e.description && <> — {e.description}</>}{e.locked && ' 🔒'}</span>;
    return (
      <div className="ev">
        <div className="ev-title">{e.locked && <Lock size={11} />}{e.projectName}</div>
        <div className="ev-sub">{e.customerName}{e.serviceName && ` · ${e.serviceName}`}</div>
        {e.description && <div className="ev-desc">{e.description}</div>}
        <div className="ev-time">{arg.timeText}</div>
      </div>
    );
  };

  const r = running.data;
  const cal = () => calRef.current?.getApi();
  const noProjects = projects.isSuccess && !projects.data.some((p) => p.active);
  const track = () => {
    const end = new Date(); end.setMinutes(Math.round(end.getMinutes() / 15) * 15, 0, 0);
    setDialog({ start: new Date(end.getTime() - 3_600_000), end });
  };
  const monthTitle = anchor.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  const title = view === 'timeGridDay' ? (cal()?.getDate() ?? anchor).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : monthTitle;
  const changeView = (v: typeof view) => { setView(v); cal()?.changeView(v); };

  return (
    <div className="tt">
      {lockDate && (
        <p className="notice"><Lock size={16} /> Zeiten bis einschließlich {new Date(lockDate + 'T00:00:00').toLocaleDateString('de-DE')} sind gesperrt und können nicht mehr geändert werden.</p>
      )}
      {noProjects && (
        <p className="notice">
          Es gibt noch keine Projekte, daher kannst du noch keine Zeit erfassen.{' '}
          {isChef ? <Link to="/einstellungen/projekte">Jetzt Kunden &amp; Projekte anlegen →</Link> : 'Bitte deinen Chef, Projekte anzulegen.'}
        </p>
      )}
      {tipOpen && !noProjects && (
        <p className="notice tip">
          <span><strong>So geht’s:</strong> Im Kalender mit der Maus ziehen, um Zeit einzutragen · Eintrag ziehen = verschieben · unteren Rand ziehen = Dauer ändern · Klick = bearbeiten.</span>
          <button className="icon-btn" aria-label="Hinweis schließen" onClick={() => { store(TIP_KEY, '1'); setTipOpen(false); }}><X size={16} /></button>
        </p>
      )}

      <section className="card tt-card">
        <div className="timer-bar">
          {r ? (
            <>
              <span className="pulse" />
              <span className="clock sm">{clock(now - new Date(r.startedAt).getTime())}</span>
              <div className="running-info">
                <strong>{r.projectName}</strong> <span className="muted">· {r.customerName}{r.serviceName && ` · ${r.serviceName}`}{r.description && ` · ${r.description}`}</span>
              </div>
              <button className="btn danger" onClick={() => stop.mutate()}><Square size={15} fill="currentColor" /> Stopp</button>
            </>
          ) : (
            <>
              <ProjectSelect projects={projects.data ?? []} name="p" value={project} onChange={setProject} />
              <ServiceSelect services={services.data ?? []} required={svcRequired} value={service} onChange={setService} name="s" />
              <input placeholder="Timer: Woran arbeitest du?" value={desc} onChange={(e) => setDesc(e.target.value)} className="grow" onKeyDown={(e) => e.key === 'Enter' && project && (!svcRequired || service) && start.mutate()} />
              <button className="btn success" disabled={!project || (svcRequired && !service)} onClick={() => start.mutate()}><Play size={15} fill="currentColor" /> Timer</button>
            </>
          )}
        </div>
        <ErrorMsg error={start.error ?? stop.error} />

        <div className="tt-toolbar">
          <div className="seg">
            <button onClick={() => cal()?.today()}>Heute</button>
            <label className="datepick" title="Zu Datum springen">
              <CalendarDays size={16} />
              <input type="date" aria-label="Zu Datum springen" onChange={(e) => e.target.value && cal()?.gotoDate(e.target.value)} />
            </label>
          </div>
          <div className="seg">
            <button aria-label="Zurück" onClick={() => cal()?.prev()}><ChevronLeft size={18} /></button>
            <button aria-label="Weiter" onClick={() => cal()?.next()}><ChevronRight size={18} /></button>
          </div>
          <h2 className="tt-title">{title}{view !== 'timeGridDay' && <span className="muted"> / KW {isoWeek(anchor)}</span>}</h2>
          <span className="chip">Σ {hrs(rangeTotal)} h</span>
          <span className="spacer" />
          {isChef && users.data && (
            <select value={viewUser} onChange={(e) => setViewUser(e.target.value)} aria-label="Zeiten von">
              {users.data.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.id === me.id ? `${u.name} (ich)` : u.name}</option>)}
            </select>
          )}
          <div className="seg view">
            <button className={view === 'timeGridWeek' ? 'on' : ''} onClick={() => changeView('timeGridWeek')}>Woche</button>
            <button className={view === 'timeGridDay' ? 'on' : ''} onClick={() => changeView('timeGridDay')}>Tag</button>
            <button className={view === 'listWeek' ? 'on' : ''} onClick={() => changeView('listWeek')}>Liste</button>
          </div>
          <button className="btn primary" onClick={track}><Plus size={17} /> Erfassen</button>
        </div>

        <FullCalendar
          ref={calRef}
          plugins={[timeGridPlugin, listPlugin, interactionPlugin]}
          locale={deLocale}
          initialView={view}
          headerToolbar={false}
          height="max(520px, calc(100vh - 235px))"
          allDaySlot={false}
          nowIndicator
          scrollTime="07:30:00"
          slotDuration="00:30:00"
          snapDuration="00:15:00"
          slotLabelFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
          eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
          selectable
          selectMirror
          unselectAuto={false}
          editable
          eventOverlap
          longPressDelay={350}
          selectLongPressDelay={350}
          eventMinHeight={22}
          selectAllow={(span) => !isLockedDay(span.start)}
          eventAllow={(drop) => !isLockedDay(drop.start)}
          dayHeaderContent={(arg) => {
            if (arg.view.type.startsWith('list')) return undefined;
            const h = dayHours.get(localISODate(arg.date));
            return (
              <div className="dh">
                <span className="dh-wd">{arg.date.toLocaleDateString('de-DE', { weekday: 'short' })}</span>
                <span className={`dh-d ${arg.isToday ? 'today' : ''}`}>{arg.date.getDate()}</span>
                <span className="dh-h">{h ? `${hrs(h)} h` : '–'}</span>
              </div>
            );
          }}
          events={events}
          eventContent={eventContent}
          datesSet={onDatesSet}
          select={onSelect}
          eventDrop={onChange}
          eventResize={onChange}
          eventClick={onEventClick}
        />
      </section>

      {dialog && (
        <EntryDialog
          key={dialog.entry?.id ?? dialog.start.getTime()}
          init={dialog}
          projects={projects.data ?? []}
          services={services.data ?? []}
          serviceRequired={svcRequired}
          onClose={() => setDialog(null)}
          onSave={(body) => (dialog.entry ? update.mutate({ id: dialog.entry.id, body }) : create.mutate(body))}
          onDelete={dialog.entry ? () => remove.mutate(dialog.entry!.id) : undefined}
          pending={create.isPending || update.isPending}
          error={create.error ?? update.error ?? remove.error}
        />
      )}
    </div>
  );
}
