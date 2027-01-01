import type { DateSelectArg, DatesSetArg, EventClickArg, EventContentArg, EventDropArg, EventInput } from '@fullcalendar/core';
import deLocale from '@fullcalendar/core/locales/de';
import interactionPlugin, { type EventResizeDoneArg } from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import FullCalendar from '@fullcalendar/react';
import timeGridPlugin from '@fullcalendar/timegrid';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Coffee, Lock, Plus, Timer } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, dateTimeDE, hm, isoWeekday, localISODate, netHours, typeLabel, workdaysOn, type Absence, type Entry, type Holiday, type Me, type Schedule, type Settings, type User } from '../../api';
import { post, useApiMutation, useToast } from '../../ui';
import { useUrlParam } from '../../urlState';

import { EntryDialog, type DialogState } from './EntryDialog';
import { auditText, hue, isoWeek, nextDay, standardDayFor } from './helpers';

export function TimePage({ me }: { me: Me }) {
  const toast = useToast();
  const calRef = useRef<FullCalendar>(null);
  const isNarrow = typeof window !== 'undefined' && window.innerWidth < 760;
  // Ansicht, Datum und Person stehen in der Adresse (…/zeit?ansicht=tag&datum=2026-09-14&person=<id>) – Neuladen und Verschicken funktionieren
  const defView = isNarrow ? 'tag' : 'woche';
  const [viewSlug, setViewSlug] = useUrlParam('ansicht', defView);
  const viewOf = { woche: 'timeGridWeek', tag: 'timeGridDay', liste: 'listWeek' } as const;
  const slugOf = { timeGridWeek: 'woche', timeGridDay: 'tag', listWeek: 'liste' } as const;
  const [view, setViewState] = useState<'timeGridWeek' | 'timeGridDay' | 'listWeek'>(viewOf[viewSlug as keyof typeof viewOf] ?? viewOf[defView]);
  const setView = (v: typeof view) => { setViewState(v); setViewSlug(slugOf[v]); };
  const [dateParam, setDateParam] = useUrlParam('datum', '');
  const [anchor, setAnchor] = useState(new Date());
  const [range, setRange] = useState<{ from: Date; to: Date } | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [userParam, setUserParam] = useUrlParam('person', me.id);
  const isChef = me.role === 'chef';
  const viewUser = isChef ? userParam : me.id;
  const setViewUser = (id: string) => setUserParam(id);
  const own = viewUser === me.id;

  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const company = settings.data?.companyName ?? 'Steuer-Pause';
  /** Titel eines Termins: „Mandant · Leistung“ (Intern: nur die Kategorie), sonst die eigene Firma */
  const aboutName = (e: Entry) => (e.aboutUserId ? users.data?.find((u) => u.id === e.aboutUserId)?.name : undefined);
  const titleOf = (e: Entry) => (e.clientName ? (e.clientKind === 'internal' ? `Intern · ${e.serviceName ?? ''}` : `${e.clientName}${e.serviceName ? ` · ${e.serviceName}` : ''}`) + (aboutName(e) ? ` · für ${aboutName(e)}` : '') : company);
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
  const remove = useApiMutation((v: { id: string; block?: boolean }) => api(`/time/entries/${v.id}${v.block ? '?block=true' : ''}`, { method: 'DELETE' }), keys, () => setDialog(null));
  const move = useApiMutation((v: { id: string; body: object }) => api(`/time/entries/${v.id}`, { method: 'PATCH', body: v.body }).then(warn), keys);

  /* Sperr-Logik (identisch zum Server: Chef-Ausnahme nur per Einstellung) */
  const lockDate = settings.data?.effectiveLockedUntil ?? null;
  const bypass = isChef && !!settings.data?.chefBypassLock;
  /** Einträge bleiben innerhalb eines Kalendertags (Ende 00:00 zählt noch zum Vortag) */
  const sameDay = (a: Date, b: Date | null) => !b || localISODate(a) === localISODate(new Date(b.getTime() - 1));
  const futureLimit = settings.data?.effectiveFutureUntil ?? null;
  const isLockedDay = (d: Date) => !bypass && ((!!lockDate && localISODate(d) <= lockDate) || (!!futureLimit && localISODate(d) > futureLimit));

  /* Tagessummen (netto) für die Kopfzeile */
  const dayHours = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of entries.data ?? []) { const k = localISODate(new Date(e.startedAt)); m.set(k, (m.get(k) ?? 0) + netHours(e)); }
    return m;
  }, [entries.data]);
  const rangeTotal = [...dayHours.values()].reduce((a, b) => a + b, 0);
  /* Pausen je Tag = Lücken zwischen dem ersten Beginn und dem letzten Ende, die nicht erfasst sind */
  const dayBreaks = useMemo(() => {
    const byDay = new Map<string, Entry[]>();
    for (const e of entries.data ?? []) { if (!e.endedAt) continue; const k = localISODate(new Date(e.startedAt)); byDay.set(k, [...(byDay.get(k) ?? []), e]); }
    const m = new Map<string, number>();
    for (const [k, list] of byDay) {
      const span = Math.max(...list.map((e) => new Date(e.endedAt!).getTime())) - Math.min(...list.map((e) => new Date(e.startedAt).getTime()));
      m.set(k, Math.max(0, span / 3_600_000 - list.reduce((a, e) => a + netHours(e), 0)));
    }
    return m;
  }, [entries.data]);
  const breakTotal = [...dayBreaks.values()].reduce((a, b) => a + b, 0);
  const footDays = useMemo(() => {
    const list: string[] = [];
    if (range) for (let d = new Date(range.from); d < range.to && list.length < 8; d.setDate(d.getDate() + 1)) list.push(localISODate(d));
    return list;
  }, [range]);
  /* Spalten der Summenleiste exakt unter die Kalenderspalten legen */
  const sumRef = useRef<HTMLDivElement>(null);
  const [sumCols, setSumCols] = useState<string | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const bar = sumRef.current;
      const heads = bar?.parentElement?.querySelectorAll<HTMLElement>('.fc-col-header-cell');
      if (!bar || !heads || heads.length === 0) { setSumCols(null); return; }
      const grid = bar.querySelector('.tt-sum-grid');
      if (!grid) { setSumCols(null); return; }
      const left = grid.getBoundingClientRect().left;
      const rects = [...heads].map((h) => h.getBoundingClientRect());
      setSumCols(`${Math.max(0, rects[0]!.left - left)}px ${rects.map((r) => `${r.width}px`).join(' ')}`);
    };
    measure();
    window.addEventListener('resize', measure);
    const ro = new ResizeObserver(measure);
    if (sumRef.current?.parentElement) ro.observe(sumRef.current.parentElement);
    return () => { window.removeEventListener('resize', measure); ro.disconnect(); };
  }, [view, range, entries.data]);

  /* Teilzeit: freie Wochentage der angezeigten Person (Mo–Fr, an denen sie laut Sollzeit nicht arbeitet) */
  const schedQ = useQuery({ queryKey: ['schedules', viewUser], queryFn: () => api<Schedule[]>(`/users/${viewUser}/schedules`) });
  const wdEntry = useMemo(() => ({ userId: viewUser, schedule: (schedQ.data ?? []).map((s) => ({ validFrom: s.validFrom, workdays: s.workdays })) }), [schedQ.data, viewUser]);
  /** Freie Wochentage sind nur leicht getönt: Zeit darf dort trotzdem erfasst werden (andere Einträge, Urlaub, Feiertage bleiben Sperre) */
  const allowOverOffDay = (ev: { classNames: string[] }) => ev.classNames.includes('off-bg') || ev.classNames.includes('bg-free');
  const isOffDay = (date: string) => { const d = new Date(`${date}T00:00:00`); return d.getDay() !== 0 && d.getDay() !== 6 && !workdaysOn(wdEntry, date).has(isoWeekday(d)); };

  /* Kalender-Events */
  const events = useMemo<EventInput[]>(() => {
    const list: EventInput[] = [];
    /* Arbeitsblöcke mit mehreren Tätigkeiten: zusammenhängende Teile (ohne Pause dazwischen) als ein geriffelter Block anzeigen */
    const blocks = new Map<string, Entry[]>();
    for (const e of entries.data ?? []) if (e.blockId && e.endedAt) (blocks.get(e.blockId) ?? blocks.set(e.blockId, []).get(e.blockId)!).push(e);
    const merged = new Set<string>();
    for (const [bid, all] of blocks) {
      all.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      if (new Set(all.map((x) => `${x.clientId}|${x.serviceId}`)).size < 2) continue; // nur eine Tätigkeit: normal anzeigen
      const segs: Entry[][] = [];
      for (const x of all) { const cur = segs[segs.length - 1]; if (cur && cur[cur.length - 1]!.endedAt === x.startedAt) cur.push(x); else segs.push([x]); }
      // Alle Teile des Blocks zeigen dieselben Tätigkeiten (mit ihrer Gesamtdauer im Block) – egal, ob sie vor oder nach der Pause liegen
      const keyOf = (y: Entry) => `${y.clientId}|${y.serviceId}|${y.description}|${y.aboutUserId ?? ''}`;
      const keys = [...new Set(all.map(keyOf))];
      const colors = keys.map((k) => { const x = all.find((y) => keyOf(y) === k)!; return `hsl(${(hue(x.clientKind === 'internal' ? x.serviceId : x.clientId) + keys.indexOf(k) * 47) % 360} 62% 50%)`; });
      const acts = keys.map((k) => { const mine = all.filter((y) => keyOf(y) === k); return { title: titleOf(mine[0]!), hours: mine.reduce((m, y) => m + netHours(y), 0) }; });
      segs.forEach((seg, n) => {
        for (const x of seg) merged.add(x.id);
        list.push({
          id: `blk-${bid}-${n}`, start: seg[0]!.startedAt, end: seg[seg.length - 1]!.endedAt!, title: 'Mehrere Tätigkeiten', editable: false,
          backgroundColor: 'var(--surface)', borderColor: colors[0], textColor: 'var(--text)', classNames: ['multi-block', ...(seg.some((x) => x.locked) ? ['locked'] : [])],
          extendedProps: { entry: seg[0], block: all, seg, acts, stripes: colors.map((c, k) => `${c} ${k * 9}px ${(k + 1) * 9}px`) },
        });
      });
    }
    for (const e of entries.data ?? []) {
      if (merged.has(e.id)) continue;
      const h = hue(e.clientKind === 'internal' ? null : e.clientId);
      list.push({
        id: e.id,
        start: e.startedAt,
        end: e.endedAt!,
        title: titleOf(e),
        editable: !e.locked,
        backgroundColor: `color-mix(in srgb, hsl(${h} 70% 55%) 30%, var(--surface))`,
        borderColor: `hsl(${h} 60% 42%)`,
        textColor: 'var(--text)',
        classNames: [...(e.locked ? ['locked'] : []), ...(e.serviceExtra ? ['extra-work'] : [])],
        extendedProps: { entry: e },
      });
    }
    if (range) {
      for (let d = new Date(range.from); d < range.to && list.length < 400; d.setDate(d.getDate() + 1)) {
        const date = localISODate(d);
        if (isOffDay(date)) list.push({ id: `off-${date}`, start: `${date}T00:00:00`, end: `${nextDay(date)}T00:00:00`, display: 'background', classNames: ['off-bg'] });
      }
    }
    for (const hd of holidays.data ?? []) {
      list.push({ id: `h-${hd.date}-${hd.name}`, start: `${hd.date}T00:00:00`, end: `${nextDay(hd.date)}T00:00:00`, display: 'background', classNames: ['hol-bg', ...(isOffDay(hd.date) ? ['bg-free'] : [])], extendedProps: { bgLabel: hd.name } });
    }
    for (const a of (absences.data ?? []).filter((x) => x.userId === viewUser)) {
      // Tage, an denen die Person laut Sollzeit ohnehin nicht arbeitet, bleiben buchbar (z. B. Urlaub Mo–Do bei einer Person, die nur freitags arbeitet)
      const label = { bgLabel: `${typeLabel[a.type]}${a.status === 'pending' ? ' (beantragt)' : ''}` };
      let segStart = a.startDate, segFree = isOffDay(a.startDate);
      const flush = (from: string, toInclusive: string, free: boolean) => list.push({ id: `a-${a.id}-${from}`, start: `${from}T00:00:00`, end: `${nextDay(toInclusive)}T00:00:00`, display: 'background', classNames: [`abs-bg-${a.type}`, ...(free ? ['bg-free'] : [])], extendedProps: label });
      let prev = a.startDate;
      for (let d = nextDay(a.startDate); d <= a.endDate; d = nextDay(d)) {
        const f = isOffDay(d);
        if (f !== segFree) { flush(segStart, prev, segFree); segStart = d; segFree = f; }
        prev = d;
      }
      flush(segStart, prev, segFree);
    }
    if (lockDate && range && !bypass) {
      const end = nextDay(lockDate);
      if (end > localISODate(range.from)) list.push({ id: 'lock', start: range.from, end: new Date(Math.min(range.to.getTime(), new Date(end + 'T00:00:00').getTime())), display: 'background', classNames: ['lock-bg'] });
    }
    if (futureLimit && range && !bypass) {
      const from = nextDay(futureLimit);
      if (from < localISODate(range.to)) list.push({ id: 'future-lock', start: `${from}T00:00:00`, end: range.to, display: 'background', classNames: ['lock-bg'] });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isOffDay/titleOf leiten sich aus den aufgeführten Werten ab
  }, [entries.data, holidays.data, absences.data, viewUser, lockDate, futureLimit, bypass, range, company, wdEntry]);

  /* Handler */
  const onDatesSet = (a: DatesSetArg) => {
    setAnchor(new Date(a.start.getTime() + 3 * 86_400_000)); // Donnerstag der Woche → Monat/KW wie Clockodo
    const now = new Date();
    setDateParam(now >= a.start && now < a.end ? '' : localISODate(a.start)); // zeigt der Kalender die heutige Woche/den heutigen Tag, bleibt die Adresse sauber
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
    const block = c.event.extendedProps.block as Entry[] | undefined;
    if (block) return setDialog({ entry: block[0]!, block, start: new Date(block[0]!.startedAt), end: new Date(block[block.length - 1]!.endedAt!) });
    setDialog({ entry, start: new Date(entry.startedAt), end: new Date(entry.endedAt!) });
  };

  const eventContent = (arg: EventContentArg) => {
    const x = arg.event.extendedProps as { entry?: Entry; bgLabel?: string; seg?: Entry[]; acts?: { title: string; hours: number }[]; stripes?: string[] };
    if (arg.event.display === 'background') return x.bgLabel ? <div className="bg-label">{x.bgLabel}</div> : undefined;
    const e = x.entry;
    if (!e) return undefined;
    if (x.seg && x.acts) {
      const total = x.seg.reduce((m, q) => m + netHours(q), 0);
      if (arg.view.type.startsWith('list')) return <span><strong>{x.acts.map((a) => `${a.title} (${hm(a.hours)} h)`).join(' + ')}</strong> <strong>· {hm(total)} h</strong></span>;
      return (
        <div className="ev ev-multi" style={{ ['--stripes' as string]: `repeating-linear-gradient(135deg, ${(x.stripes ?? []).join(', ')})` }}>
          <div className="ev-head"><span className="ev-title">{x.acts.length} Tätigkeiten</span><span className="ev-dur">{hm(total)} h</span></div>
          {x.acts.map((a) => <div key={a.title} className="ev-desc">{a.title} · {hm(a.hours)} h</div>)}
        </div>
      );
    }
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
        <div className="ev-head"><span className="ev-title">{e.locked && <Lock size={11} />}{titleOf(e)}{e.serviceExtra && <span className="extra-tag">Extra</span>}</span><span className="ev-dur">{hm(netHours(e))} h</span></div>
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
              {users.data.filter((u) => !u.archived).map((u) => <option key={u.id} value={u.id}>{u.id === me.id ? `${u.name} (ich)` : u.name}</option>)}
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
          initialDate={/^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : undefined}
          headerToolbar={false}
          viewDidMount={(a) => { a.el.querySelectorAll('.fc-scroller').forEach((e) => e.setAttribute('tabindex', '0')); /* Tastatur: scrollbare Fläche erreichbar (WCAG) */ a.el.querySelectorAll('table.fc-scrollgrid').forEach((e) => e.setAttribute('role', 'presentation')); /* reine Layout-Tabelle, sonst fehlen ARIA-Kindelemente */ }}
          height="100%"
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
          eventOverlap={allowOverOffDay}
          selectOverlap={allowOverOffDay}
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
        <div className="tt-sum" ref={sumRef} role="region" aria-label="Summen: gearbeitet und Pausen">
          <div className="tt-sum-total">
            <span><Timer size={15} /> Gearbeitet <strong>{hm(rangeTotal)} h</strong></span>
            <span><Coffee size={15} /> Pausen <strong>{hm(breakTotal)} h</strong></span>
            <span className="muted small">{view === 'timeGridDay' ? 'am Tag' : 'in dieser Woche'}</span>
          </div>
          {view === 'timeGridWeek' && (
            <div className="tt-sum-grid" style={sumCols ? { gridTemplateColumns: sumCols } : { gridTemplateColumns: `3rem repeat(${Math.max(1, footDays.length)}, 1fr)` }}>
              <div className="tt-sum-lab"><span title="Gearbeitet"><Timer size={14} /></span><span title="Pause"><Coffee size={14} /></span></div>
              {footDays.map((d) => (
                <div key={d} className="tt-sum-day">
                  <span>{dayHours.get(d) ? `${hm(dayHours.get(d)!)} h` : '–'}</span>
                  <span className="muted">{dayBreaks.get(d) ? `${hm(dayBreaks.get(d)!)} h` : '–'}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {dialog && (
        <EntryDialog
          key={dialog.entry?.id ?? dialog.start.getTime()}
          init={dialog}
          people={isChef ? (users.data ?? []).filter((u) => !u.archived).map((u) => ({ id: u.id, name: u.name })) : undefined}
          offDay={isOffDay}
          standardDay={(date) => standardDayFor(me.dayTemplates, settings.data?.defaultDay, date)}
          onClose={() => setDialog(null)}
          onSave={(body, more) => {
            if (dialog.entry) return update.mutate({ id: dialog.entry.id, body: dialog.block ? { ...body, replaceBlock: true } : body });
            setPendingMore({ more, end: new Date(body.endedAt as string) });
            create.mutate(body);
          }}
          onDelete={dialog.entry ? () => remove.mutate({ id: dialog.entry!.id, block: !!dialog.block }) : undefined}
          pending={create.isPending || update.isPending}
          error={create.error ?? update.error ?? remove.error}
        />
      )}
    </div>
  );
}

