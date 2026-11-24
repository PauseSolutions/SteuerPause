import type { DateSelectArg, DatesSetArg, EventClickArg, EventContentArg, EventDropArg, EventInput } from '@fullcalendar/core';
import deLocale from '@fullcalendar/core/locales/de';
import interactionPlugin, { type EventResizeDoneArg } from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import FullCalendar from '@fullcalendar/react';
import timeGridPlugin from '@fullcalendar/timegrid';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Clock, Lock, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, dateTimeDE, hm, isoWeekday, localISODate, netHours, typeLabel, workdaysOn, type Absence, type Entry, type Holiday, type Me, type Project, type Schedule, type Settings, type User } from '../api';
import { DateField, ErrorMsg, TimeField, post, useApiMutation, useToast } from '../ui';

/* ---------- Helfer ---------- */
/** Terminfarben: „Kein Projekt“ = Markenrot, Projekte bekommen stabile Töne aus einer zur Marke passenden Palette (kein Lila/Neon) */
const HUES = [8, 30, 46, 92, 158, 192, 212, 336];
const hue = (id?: string | null) => { if (!id) return HUES[0]!; let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return HUES[1 + (h % (HUES.length - 1))]!; };
const nextDay = (iso: string) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + 1); return localISODate(d); };
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0); };
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** ISO-Kalenderwoche */
const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
};
const auditText = (e: Entry) =>
  `Erstellt: ${dateTimeDE(e.createdAt)}${e.createdByName ? ` von ${e.createdByName}` : ''}\nGeändert: ${dateTimeDE(e.updatedAt)}${e.updatedByName ? ` von ${e.updatedByName}` : ''}`;

/* ---------- Dialog zum Anlegen/Bearbeiten (nach Clockodo-Vorbild) ---------- */
interface DialogState { entry?: Entry; start: Date; end: Date }

function EntryDialog({ init, projects, offDay, onClose, onSave, onDelete, pending, error }: {
  init: DialogState; projects: Project[]; offDay?: (date: string) => boolean; onClose: () => void;
  onSave: (body: Record<string, unknown>, createMore: boolean) => void; onDelete?: () => void; pending: boolean; error: unknown;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const e = init.entry;

  const [date, setDate] = useState(localISODate(init.start));
  const [start, setStart] = useState(hhmm(init.start));
  const [end, setEnd] = useState(hhmm(init.end));
  const [brks, setBrks] = useState<{ at: string; min: number }[]>([{ at: '', min: 0 }]);
  const brk = brks.reduce((sum, b) => sum + (b.min || 0), 0); // Pausenminuten gesamt
  const setBrk = (i: number, patch: Partial<{ at: string; min: number }>) => setBrks((l) => l.map((b, n) => (n === i ? { ...b, ...patch } : b)));
  const [dur, setDur] = useState('');
  const DELETED = '__deleted__';
  const initialProject = e?.projectId ?? (e?.deletedProjectName ? DELETED : ''); // Standard: Kein Projekt
  const [project, setProject] = useState(initialProject);
  const [desc, setDesc] = useState(e?.description ?? '');
  const [more, setMore] = useState(false);
  const [localErr, setLocalErr] = useState('');

  const netMin = Math.max(0, toMin(end) - toMin(start) - brk);
  useEffect(() => setDur(fromMin(netMin)), [netMin]);
  const selectable = projects.filter((p) => p.active || p.id === project);

  const applyDuration = (v: string) => {
    if (!/^\d{1,2}:\d{2}$/.test(v)) return setDur(fromMin(netMin));
    const total = toMin(v) + brk;
    setEnd(fromMin(Math.min(total + toMin(start), 24 * 60 - 1)));
  };

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    setLocalErr('');
    const s = new Date(`${date}T${start}`);
    const en = new Date(`${date}T${end}`);
    if (!(en > s)) return setLocalErr('Das Ende muss nach dem Beginn liegen.');
    const used = brks.filter((b) => b.min > 0).sort((x, y) => toMin(x.at) - toMin(y.at));
    let prevEnd = s;
    for (const [i, b] of used.entries()) {
      const nr = used.length > 1 ? `Die ${i + 1}. Pause` : 'Die Pause';
      if (!b.at) return setLocalErr('Bitte angeben, wann die Pause beginnt.');
      const bs = new Date(`${date}T${b.at}`);
      if (bs <= prevEnd) return setLocalErr(`${nr} muss nach dem Beginn bzw. der vorherigen Pause starten.`);
      prevEnd = new Date(bs.getTime() + b.min * 60_000);
      if (prevEnd >= en) return setLocalErr(`${nr} muss vor dem Ende enden.`);
    }
    const breaks = used.map((b) => ({ at: new Date(`${date}T${b.at}`).toISOString(), minutes: b.min }));
    // Beim Bearbeiten wird das Projekt nur gesendet, wenn es geändert wurde (so bleibt „gelöscht“ erhalten, wenn man es nicht anfasst)
    const projectPart = !e || project !== initialProject ? { projectId: project === DELETED ? undefined : project || null } : {};
    onSave({ ...projectPart, description: desc, startedAt: s.toISOString(), endedAt: en.toISOString(), ...(breaks.length ? { breaks } : {}) }, more);
  };

  /**
   * Live-Prüfung (gleiche Regeln wie der Server): Fehler sperren das Speichern, Hinweise nicht.
   * Alles wird oben im roten Bereich als Kacheln angezeigt und verschwindet, sobald es behoben ist.
   */
  const hmm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const sMin = toMin(start);
  const eMin = toMin(end);
  const issues: string[] = [];
  const notes: string[] = [];
  const segs: { from: number; to: number; gapAfter: number }[] = [];
  if (!(eMin > sMin)) issues.push('Das Ende muss nach dem Beginn liegen.');
  else {
    const list = brks.filter((b) => b.min > 0).sort((x, y) => toMin(x.at) - toMin(y.at));
    let cursor = sMin;
    let ok = true;
    list.forEach((b, i) => {
      if (!ok) return;
      const label = list.length > 1 ? `${i + 1}. Pause` : 'Pause';
      if (!b.at) { issues.push(`${label}: Bitte angeben, wann sie beginnt.`); ok = false; return; }
      const bs = toMin(b.at);
      const be = bs + b.min;
      if (bs <= cursor) { issues.push(`${label} (${b.at}–${fromMin(Math.min(be, 1439))}) muss nach ${i ? 'der vorherigen Pause' : `dem Beginn (${start})`} starten.`); ok = false; return; }
      if (be >= eMin) { issues.push(`${label} (${b.at}–${fromMin(Math.min(be, 1439))}) muss vor dem Ende (${end}) enden.`); ok = false; return; }
      segs.push({ from: cursor, to: bs, gapAfter: b.min });
      cursor = be;
    });
    if (ok) {
      segs.push({ from: cursor, to: eMin, gapAfter: 0 });
      // Pausen unter 15 Minuten unterbrechen die Arbeit nicht (Arbeitszeitgesetz)
      const stretches: { from: number; to: number }[] = [];
      segs.forEach((sg, i) => {
        const prev = segs[i - 1];
        if (prev && prev.gapAfter < 15) stretches[stretches.length - 1]!.to = sg.to;
        else stretches.push({ from: sg.from, to: sg.to });
      });
      for (const st of stretches)
        if (st.to - st.from > 360)
          issues.push(`${fromMin(st.from)}–${fromMin(st.to)}: ${hmm(st.to - st.from)} Std. am Stück ohne Pause – höchstens 6 Stunden sind erlaubt. Bitte eine Pause einplanen (mind. 15 Minuten).`);
      const work = segs.reduce((sum, sg) => sum + (sg.to - sg.from), 0);
      const valid = segs.reduce((sum, sg) => sum + (sg.gapAfter >= 15 ? sg.gapAfter : 0), 0);
      const need = work > 540 ? 45 : work > 360 ? 30 : 0;
      if (issues.length === 0 && valid < need) notes.push(`Bei ${hmm(work)} Std. Arbeitszeit sind mindestens ${need} Minuten Pause vorgeschrieben (eingetragen: ${valid}). Du kannst speichern, deine Vorgesetzten sehen den Hinweis.`);
      if (issues.length === 0 && work > 600) notes.push(`Mehr als 10 Stunden Arbeitszeit am Tag (${hmm(work)} Std.) – das ist gesetzlich nicht zulässig. Du kannst speichern, deine Vorgesetzten sehen den Hinweis.`);
    }
  }
  const segTxt = segs.map((sg) => `${fromMin(sg.from)}–${fromMin(sg.to)}`).join(' und ');

  return (
    <dialog ref={ref} className="modal tt-modal" onClose={onClose} onClick={(ev) => ev.target === ref.current && onClose()}>
      <form onSubmit={submit}>
        <div className="md-head">
          <span className="md-tab"><Clock size={15} /> {e ? 'Eintrag bearbeiten' : 'Zeit erfassen'}</span>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={() => ref.current?.close()}><X size={20} /></button>
        </div>

        <div className="md-blue">
          <label>Datum<DateField required value={date} onChange={setDate} label="Datum" /></label>
          <label>Dauer
            <input type="text" inputMode="numeric" value={dur} onChange={(ev) => setDur(ev.target.value)} onBlur={(ev) => applyDuration(ev.target.value)} placeholder="H:MM" aria-label="Dauer" />
          </label>
          <label>Beginn<TimeField required value={start} onChange={setStart} label="Beginn" /></label>
          <label>Ende<TimeField required value={end} onChange={setEnd} label="Ende" /></label>
          <div className="md-full pauses">
            <span className="pauses-label">{brks.length > 1 ? 'Pausen' : 'Pause'} (ab 6 Std. Pflicht)</span>
            {brks.map((b, i) => (
              <div key={i} className="pause-row">
                <span className="md-suffix pause">
                  <span>um</span><TimeField value={b.at} onChange={(v) => setBrk(i, { at: v })} label={`Pausenbeginn ${i + 1}`} />
                  <span>für</span><input type="number" min={0} max={600} step={5} value={b.min || ''} placeholder="0" onChange={(ev) => setBrk(i, { min: Math.max(0, Number(ev.target.value) || 0) })} aria-label={`Pausendauer ${i + 1} in Minuten`} />
                  <span>Min.</span>
                </span>
                {brks.length > 1 && <button type="button" className="pause-x" aria-label="Pause entfernen" onClick={() => setBrks((l) => l.filter((_, n) => n !== i))}><X size={16} /></button>}
              </div>
            ))}
            {brks.length < 5 && <button type="button" className="pause-add" onClick={() => setBrks((l) => [...l, { at: '', min: 0 }])}><Plus size={14} /> Weitere Pause</button>}
          </div>
          {offDay?.(date) && <span className="md-full md-hint note">An diesem Wochentag arbeitet die Person laut Sollzeit nicht – die erfasste Zeit zählt vollständig als Plusstunden.</span>}
          {issues.map((m) => <span key={m} className="md-full md-hint warn"><TriangleAlert size={15} /> {m}</span>)}
          {notes.map((m) => <span key={m} className="md-full md-hint note">{m}</span>)}
          {issues.length === 0 && segs.length > 1 && <span className="md-full md-hint">Wird als {segs.length} Einträge erfasst: {segTxt}</span>}
        </div>

        <div className="md-body">
          <label className="md-label">Projekt (optional)
            <select value={project} onChange={(ev) => setProject(ev.target.value)}>
              <option value="">Kein Projekt</option>
              {e?.deletedProjectName && <option value={DELETED}>{e.deletedProjectName} (gelöscht)</option>}
              {selectable.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? '' : ' (archiviert)'}</option>)}
            </select>
          </label>
          <label className="md-label">Beschreibung
            <textarea rows={3} maxLength={1000} value={desc} onChange={(ev) => setDesc(ev.target.value)} placeholder="Beschreibung eingeben …" autoFocus />
            <span className="md-count">{desc.length}/1000</span>
          </label>

          {e && (
            <div className="audit">
              <div><strong>Erstellt</strong> {dateTimeDE(e.createdAt)}{e.createdByName && <> · {e.createdByName}</>}</div>
              <div><strong>Zuletzt geändert</strong> {dateTimeDE(e.updatedAt)}{e.updatedByName && <> · {e.updatedByName}</>}</div>
            </div>
          )}

          <ErrorMsg error={localErr ? new Error(localErr) : error} />
          <div className="md-foot">
            {onDelete && <button type="button" className="btn ghost-danger" onClick={() => confirm('Eintrag löschen?') && onDelete()}><Trash2 size={16} /> Löschen</button>}
            <span className="spacer" />
            {!e && <label className="check"><input type="checkbox" checked={more} onChange={(ev) => setMore(ev.target.checked)} /> Weitere erstellen</label>}
            <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button>
            <button className="btn primary" disabled={pending || issues.length > 0} title={issues.length ? 'Bitte erst die roten Hinweise beheben' : undefined}>Speichern</button>
          </div>
        </div>
      </form>
    </dialog>
  );
}

/* ---------- Seite ---------- */
export function TimePage({ me }: { me: Me }) {
  const toast = useToast();
  const calRef = useRef<FullCalendar>(null);
  const isNarrow = typeof window !== 'undefined' && window.innerWidth < 760;
  const [view, setView] = useState<'timeGridWeek' | 'timeGridDay' | 'listWeek'>(isNarrow ? 'timeGridDay' : 'timeGridWeek');
  const [anchor, setAnchor] = useState(new Date());
  const [range, setRange] = useState<{ from: Date; to: Date } | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [viewUser, setViewUser] = useState(me.id);
  const isChef = me.role === 'chef';
  const own = viewUser === me.id;

  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/projects') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const company = settings.data?.companyName ?? 'Steuer-Pause';
  /** Titel eines Termins: Projekt, sonst „Name (gelöscht)“, sonst die eigene Firma */
  const titleOf = (e: Entry) => e.projectName ?? (e.deletedProjectName ? `${e.deletedProjectName} (gelöscht)` : company);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users'), enabled: isChef });
  const viewState = isChef ? users.data?.find((u) => u.id === viewUser)?.effectiveState ?? me.state : me.state;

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

  const keys = [['entries'], ['overtime'], ['compliance'], ['overview']];
  /** Hinweise des Servers (z. B. Pause zu kurz) nach dem Speichern anzeigen */
  const warn = <T,>(r: T) => { ((r as { warnings?: string[] })?.warnings ?? []).forEach((w) => toast(`Hinweis: ${w}`, 'error')); return r; };
  const afterSave = (more: boolean, prevEnd: Date) => {
    if (more) {
      toast('Gespeichert – nächster Eintrag');
      setDialog({ start: prevEnd, end: new Date(prevEnd.getTime() + 3_600_000) });
    } else setDialog(null);
  };
  const [pendingMore, setPendingMore] = useState<{ more: boolean; end: Date }>({ more: false, end: new Date() });
  const create = useApiMutation((v: Record<string, unknown>) => post('/time/entries', { ...v, ...(own ? {} : { userId: viewUser }) }).then(warn), keys, () => afterSave(pendingMore.more, pendingMore.end));
  const update = useApiMutation((v: { id: string; body: object }) => api(`/time/entries/${v.id}`, { method: 'PATCH', body: v.body }).then(warn), keys, () => setDialog(null));
  const remove = useApiMutation((id: string) => api(`/time/entries/${id}`, { method: 'DELETE' }), keys, () => setDialog(null));
  const move = useApiMutation((v: { id: string; body: object }) => api(`/time/entries/${v.id}`, { method: 'PATCH', body: v.body }).then(warn), keys);

  /* Sperr-Logik (identisch zum Server: Chef-Ausnahme nur per Einstellung) */
  const lockDate = settings.data?.effectiveLockedUntil ?? null;
  const bypass = isChef && !!settings.data?.chefBypassLock;
  /** Einträge bleiben innerhalb eines Kalendertags (Ende 00:00 zählt noch zum Vortag) */
  const sameDay = (a: Date, b: Date | null) => !b || localISODate(a) === localISODate(new Date(b.getTime() - 1));
  const isLockedDay = (d: Date) => !!lockDate && !bypass && localISODate(d) <= lockDate;

  /* Tagessummen (netto) für die Kopfzeile */
  const dayHours = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of entries.data ?? []) { const k = localISODate(new Date(e.startedAt)); m.set(k, (m.get(k) ?? 0) + netHours(e)); }
    return m;
  }, [entries.data]);
  const rangeTotal = [...dayHours.values()].reduce((a, b) => a + b, 0);

  /* Teilzeit: freie Wochentage der angezeigten Person (Mo–Fr, an denen sie laut Sollzeit nicht arbeitet) */
  const schedQ = useQuery({ queryKey: ['schedules', viewUser], queryFn: () => api<Schedule[]>(`/users/${viewUser}/schedules`) });
  const wdEntry = useMemo(() => ({ userId: viewUser, schedule: (schedQ.data ?? []).map((s) => ({ validFrom: s.validFrom, workdays: s.workdays })) }), [schedQ.data, viewUser]);
  const isOffDay = (date: string) => { const d = new Date(`${date}T00:00:00`); return d.getDay() !== 0 && d.getDay() !== 6 && !workdaysOn(wdEntry, date).has(isoWeekday(d)); };

  /* Kalender-Events */
  const events = useMemo<EventInput[]>(() => {
    const list: EventInput[] = [];
    for (const e of entries.data ?? []) {
      const h = hue(e.projectId ?? (e.deletedProjectName ? `deleted:${e.deletedProjectName}` : null));
      list.push({
        id: e.id,
        start: e.startedAt,
        end: e.endedAt!,
        title: titleOf(e),
        editable: !e.locked,
        backgroundColor: `color-mix(in srgb, hsl(${h} 70% 55%) 30%, var(--surface))`,
        borderColor: `hsl(${h} 60% 42%)`,
        textColor: 'var(--text)',
        classNames: e.locked ? ['locked'] : [],
        extendedProps: { entry: e },
      });
    }
    if (range) {
      for (let d = new Date(range.from); d < range.to && list.length < 400; d.setDate(d.getDate() + 1)) {
        const date = localISODate(d);
        if (isOffDay(date)) list.push({ id: `off-${date}`, start: `${date}T00:00:00`, end: `${nextDay(date)}T00:00:00`, display: 'background', classNames: ['off-bg'], extendedProps: { bgLabel: 'arbeitet nicht' } });
      }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isOffDay/titleOf leiten sich aus den aufgeführten Werten ab
  }, [entries.data, holidays.data, absences.data, viewUser, lockDate, bypass, range, company, wdEntry]);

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
    if (!entry) return;
    if (entry.locked) return toast('Dieser Zeitraum ist gesperrt.', 'error');
    setDialog({ entry, start: new Date(entry.startedAt), end: new Date(entry.endedAt!) });
  };

  const eventContent = (arg: EventContentArg) => {
    const x = arg.event.extendedProps as { entry?: Entry; bgLabel?: string };
    if (arg.event.display === 'background') return x.bgLabel ? <div className="bg-label">{x.bgLabel}</div> : undefined;
    const e = x.entry;
    if (!e) return undefined;
    if (arg.view.type.startsWith('list'))
      return (
        <span>
          <strong>{titleOf(e)}</strong>{e.description && <> — {e.description}</>} <strong>· {hm(netHours(e))} h</strong>
          {e.locked && ' 🔒'}
          <span className="muted small"> · erstellt {dateTimeDE(e.createdAt)}{e.createdByName && ` (${e.createdByName})`} · geändert {dateTimeDE(e.updatedAt)}{e.updatedByName && ` (${e.updatedByName})`}</span>
        </span>
      );
    return (
      <div className="ev">
        <div className="ev-head"><span className="ev-title">{e.locked && <Lock size={11} />}{titleOf(e)}</span><span className="ev-dur">{hm(netHours(e))} h</span></div>
        {e.description && <div className="ev-desc">{e.description}</div>}
      </div>
    );
  };

  const cal = () => calRef.current?.getApi();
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
      <section className="card tt-card">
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
          <span className="chip">Σ {hm(rangeTotal)} h</span>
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
          viewDidMount={(a) => a.el.querySelectorAll('.fc-scroller').forEach((e) => e.setAttribute('tabindex', '0'))} /* Tastatur: scrollbare Fläche erreichbar (WCAG) */
          height="max(520px, calc(100vh - 215px))"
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
          eventOverlap={false}
          selectOverlap={false}
          longPressDelay={350}
          selectLongPressDelay={350}
          eventMinHeight={22}
          selectAllow={(span) => !isLockedDay(span.start) && sameDay(span.start, span.end)}
          eventAllow={(drop, dragged) => !isLockedDay(drop.start) && sameDay(drop.start, drop.end) && (!dragged?.start || localISODate(dragged.start) === localISODate(drop.start))}
          dayHeaderContent={(arg) => {
            if (arg.view.type.startsWith('list')) return undefined;
            const h = dayHours.get(localISODate(arg.date));
            return (
              <div className="dh">
                <span className="dh-wd">{arg.date.toLocaleDateString('de-DE', { weekday: 'short' })}</span>
                <span className={`dh-d ${arg.isToday ? 'today' : ''}`}>{arg.date.getDate()}</span>
                <span className="dh-h">{h ? `${hm(h)} h` : '–'}</span>
              </div>
            );
          }}
          events={events}
          eventContent={eventContent}
          eventDidMount={(info) => {
            const en = info.event.extendedProps.entry as Entry | undefined;
            if (en) info.el.title = `${titleOf(en)}\n${hm(netHours(en))} h\n\n${auditText(en)}`;
          }}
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
          offDay={isOffDay}
          onClose={() => setDialog(null)}
          onSave={(body, more) => {
            if (dialog.entry) return update.mutate({ id: dialog.entry.id, body });
            setPendingMore({ more, end: new Date(body.endedAt as string) });
            create.mutate(body);
          }}
          onDelete={dialog.entry ? () => remove.mutate(dialog.entry!.id) : undefined}
          pending={create.isPending || update.isPending}
          error={create.error ?? update.error ?? remove.error}
        />
      )}
    </div>
  );
}

