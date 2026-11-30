import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronLeft, ChevronRight, GripVertical, RotateCcw, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useUrlParam } from '../urlState';
import { absenceBadge, api, isoWeekday, localISODate, typeLabel, workdaysOn, type Absence, type Holiday, type Me, type User, type UserWorkdays } from '../api';
import { Card } from '../ui';

const typeLetter = { vacation: 'U', sick: 'K', other: 'A' } as const;
const dayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** Monatsübersicht aller Kollegen mit Feiertagen des eigenen Bundeslandes */
export function TeamCalendar({ me }: { me: Me }) {
  const nowYm = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();
  const [ym, setYm] = useUrlParam('monat', nowYm); // …/start?monat=2026-09
  const month = /^\d{4}-\d{2}$/.test(ym) ? new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1, 1) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const setMonth = (d: Date) => setYm(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  const y = month.getFullYear();
  const m = month.getMonth();
  const last = new Date(y, m + 1, 0).getDate();
  const today = localISODate(new Date());
  const id = (d: number) => iso(y, m, d);

  const team = useQuery({ queryKey: ['team', y, m], queryFn: () => api<Absence[]>(`/absences/team?from=${id(1)}&to=${id(last)}`) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'archived' | 'employmentEnd'>[]>('/users') });
  const wdQ = useQuery({ queryKey: ['workdays'], queryFn: () => api<UserWorkdays[]>('/users/workdays'), staleTime: 60_000 });
  const wdBy = new Map((wdQ.data ?? []).map((w) => [w.userId, w]));
  const holidays = useQuery({ queryKey: ['holidays', y, me.state], queryFn: () => api<Holiday[]>(`/holidays?year=${y}&state=${me.state}`) });
  const hol = new Map((holidays.data ?? []).filter((h) => !h.half).map((h) => [h.date, h.name]));
  const halfDay = new Map((holidays.data ?? []).filter((h) => h.half).map((h) => [h.date, h.name])); // betrieblich halbe Tage
  // Eigene Reihenfolge der Kollegen (pro Person in der Datenbank); nicht genannte folgen alphabetisch
  const qc = useQueryClient();
  const orderQ = useQuery({ queryKey: ['teamOrder'], queryFn: () => api<{ ids: string[]; hidden: string[] }>('/auth/team-order') });
  const [sorting, setSorting] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const rank = new Map((orderQ.data?.ids ?? []).map((uid, i) => [uid, i]));
  const [localHidden, setLocalHidden] = useState<string[] | null>(null); // sofortige Anzeige des Häkchens, bis der Server-Stand da ist
  useEffect(() => { setLocalHidden(null); }, [orderQ.data]);
  const hiddenIds = new Set(localHidden ?? orderQ.data?.hidden ?? []);
  const all = (users.data ?? []).filter((u) => !u.archived).sort((a, b) => (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6) || a.name.localeCompare(b.name, 'de'));
  // Beim Anpassen sind alle sichtbar (mit Häkchen); danach nur noch die gewählten
  const rows = sorting ? all : all.filter((u) => !hiddenIds.has(u.id));
  const hiddenCount = all.filter((u) => hiddenIds.has(u.id)).length;
  const saveView = (ids: string[], hidden: string[]) => {
    qc.setQueryData(['teamOrder'], { ids, hidden }); // sofort anzeigen
    api('/auth/team-order', { method: 'PUT', body: { ids, hidden } }).catch(() => qc.invalidateQueries({ queryKey: ['teamOrder'] }));
  };
  const move = (uid: string, to: number) => {
    const ids = all.map((r) => r.id);
    const from = ids.indexOf(uid);
    if (from < 0 || to < 0 || to >= ids.length || to === from) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    saveView(ids, [...hiddenIds]);
  };
  const toggleShown = (uid: string) => {
    const next = new Set(hiddenIds);
    if (next.has(uid)) next.delete(uid); else next.add(uid);
    setLocalHidden([...next]);
    saveView(all.map((r) => r.id), [...next]);
  };
  // Wie viele sind an einem Tag da? (Werktag, kein Feiertag, nicht frei wegen Teilzeit, keine genehmigte Abwesenheit)
  const presentOn = (day: number) => {
    const d = id(day);
    const wd = new Date(y, m, day).getDay();
    if (wd === 0 || wd === 6 || hol.has(d)) return null;
    return rows.filter((u) => {
      const works = workdaysOn(wdBy.get(u.id), d).has(isoWeekday(new Date(y, m, day))) && !(u.employmentEnd && d > u.employmentEnd);
      const away = (team.data ?? []).some((x) => x.userId === u.id && x.status === 'approved' && x.startDate <= d && x.endDate >= d);
      return works && !away;
    }).length;
  };
  const todayDay = today.startsWith(`${y}-${pad(m + 1)}`) ? Number(today.slice(8)) : null;
  const todayPresent = todayDay ? presentOn(todayDay) : null;

  return (
    <Card
      title="Team: wer ist wann da?"
      actions={
        <div className="row wrap" style={{ margin: 0 }}>
        <button type="button" className={`btn sm ${sorting ? 'primary' : ''}`} aria-pressed={sorting} onClick={() => setSorting((v) => !v)} title="Kollegen ein-/ausblenden und die Reihenfolge ändern – wird nur für dich gespeichert">{sorting ? <><Check size={15} /> Fertig</> : <><ArrowUpDown size={15} /> Ansicht anpassen</>}</button>
        {sorting && (!!orderQ.data?.ids.length || hiddenCount > 0) && <button type="button" className="btn sm" onClick={() => saveView([], [])} title="Alle Kollegen anzeigen, alphabetisch sortiert"><RotateCcw size={15} /> Zurücksetzen</button>}
        <div className="seg">
          <button type="button" aria-label="Vorheriger Monat" onClick={() => setMonth(new Date(y, m - 1, 1))}><ChevronLeft size={17} /></button>
          <button type="button" style={{ cursor: 'default', minWidth: '9.5rem', justifyContent: 'center', textTransform: 'capitalize' }}>{month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</button>
          <button type="button" aria-label="Nächster Monat" onClick={() => setMonth(new Date(y, m + 1, 1))}><ChevronRight size={17} /></button>
        </div>
        </div>
      }
    >
      {todayPresent != null && (
        <p className="cal-summary"><strong>{todayPresent}</strong> von {rows.length} {rows.length === 1 ? 'Person ist' : 'Personen sind'} heute da{rows.length - todayPresent > 0 && <> · <strong>{rows.length - todayPresent}</strong> abwesend oder frei</>}{hiddenCount > 0 && !sorting && <span className="muted"> · {hiddenCount} ausgeblendet</span>}</p>
      )}
      {todayPresent == null && hiddenCount > 0 && !sorting && <p className="cal-summary muted">{hiddenCount} ausgeblendet</p>}
      <div className="scroll" tabIndex={0} role="region" aria-label="Teamkalender, mit Pfeiltasten scrollbar">
        <table className={`cal ${sorting ? 'sorting' : ''}`}>
          <thead>
            <tr>
              <th><span className="sr-only">Mitarbeiter</span></th>
              {Array.from({ length: last }, (_, i) => {
                const d = i + 1;
                const wd = new Date(y, m, d).getDay();
                return <th key={d} className={`${wd === 0 || wd === 6 ? 'we' : ''} ${hol.has(id(d)) ? 'hol' : halfDay.has(id(d)) ? 'half' : ''} ${id(d) === today ? 'today' : ''}`} title={hol.get(id(d)) ?? (halfDay.has(id(d)) ? `${halfDay.get(id(d))} (halber Tag frei)` : undefined)}><span className="dn">{d}</span><small>{dayNames[wd]}</small></th>;
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((u, ri) => (
              <tr key={u.id} className={`${dragId === u.id ? 'dragging' : ''} ${sorting && hiddenIds.has(u.id) ? 'muted-row' : ''}`} draggable={sorting} onDragStart={(e) => { setDragId(u.id); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => setDragId(null)} onDragOver={(e) => { if (sorting && dragId) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (dragId) move(dragId, ri); setDragId(null); }}>
                <th className="who"><span>{sorting && (
                    <span className="sort-ctl">
                      <input type="checkbox" checked={!hiddenIds.has(u.id)} onChange={() => toggleShown(u.id)} aria-label={`${u.name} im Kalender anzeigen`} title="Im Kalender anzeigen" />
                      <GripVertical size={15} className="grip" aria-hidden="true" />
                      <button type="button" className="icon-btn" aria-label={`${u.name} nach oben`} disabled={ri === 0} onClick={() => move(u.id, ri - 1)}><ArrowUp size={14} /></button>
                      <button type="button" className="icon-btn" aria-label={`${u.name} nach unten`} disabled={ri === rows.length - 1} onClick={() => move(u.id, ri + 1)}><ArrowDown size={14} /></button>
                    </span>
                  )}<i className="avatar sm">{initials(u.name)}</i>{u.name}{(() => { const sc = wdBy.get(u.id)?.schedule; return sc?.length && sc.every((s) => s.workdays === '') ? <small className="muted"> · nicht verfügbar</small> : null; })()}</span></th>
                {Array.from({ length: last }, (_, i) => {
                  const d = id(i + 1);
                  const a = (team.data ?? []).find((x) => x.userId === u.id && x.startDate <= d && x.endDate >= d);
                  const wd = new Date(y, m, i + 1).getDay();
                  // Teilzeit: Wochentage, an denen die Person nicht arbeitet (Mo–Fr), sind „frei“ – keine Abwesenheit
                  const ended = !!u.employmentEnd && d > u.employmentEnd; // Vertrag beendet (nur für die Leitung sichtbar)
                  const off = ended || (wd !== 0 && wd !== 6 && !workdaysOn(wdBy.get(u.id), d).has(isoWeekday(new Date(y, m, i + 1))));
                  const needAU = !off && !!a?.sickNote?.required && !a.sickNote.confirmed;
                  const never = workdaysOn(wdBy.get(u.id), d).size === 0; // arbeitet nie (Freelancer)
                  const title = off ? (ended ? 'Vertrag beendet' : never ? 'nicht verfügbar' : 'arbeitet nicht (Teilzeit)') : a ? `${a.type === 'other' && a.userId !== me.id && me.role !== 'chef' ? 'Abwesend' : typeLabel[a.type]} (${absenceBadge(a).label})` : hol.get(d) ?? (halfDay.has(d) ? `${halfDay.get(d)} (halber Tag frei)` : undefined);
                  return <td key={i} className={`${wd === 0 || wd === 6 ? 'we' : ''} ${hol.has(d) ? 'hol' : halfDay.has(d) ? 'half' : ''} ${d === today ? 'today' : ''} ${off ? 'off' : a ? `abs ${a.type} ${a.status}` : ''} ${needAU ? 'need' : ''}`} title={title}>{(() => { const mark = needAU ? '!' : off ? '' : a ? typeLetter[a.type] : hol.has(d) ? 'F' : halfDay.has(d) ? '½' : ''; return mark ? <span className="c">{mark}</span> : null; })()}</td>;
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th className="who">Anwesend</th>
              {Array.from({ length: last }, (_, i) => { const n = presentOn(i + 1); return <td key={i} className={`cnt ${n == null ? 'we' : n < rows.length / 2 ? 'low' : ''} ${id(i + 1) === today ? 'today' : ''}`}>{n ?? ''}</td>; })}
            </tr>
          </tfoot>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={last + 1} className="muted"><Users size={16} /> Keine Mitarbeiter</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted small cal-legend">
        <span className="legend abs vacation approved" /> Urlaub (U) <span className="legend abs vacation pending" /> beantragt <span className="legend abs sick approved" /> {me.role === 'chef' ? 'krank (K) / abwesend (A)' : 'abwesend (A)'} <span className="legend hol" /> Feiertag (F){[...halfDay.keys()].length > 0 && <> <span className="legend half" /> halber Tag frei</>}{[...wdBy.values()].some((w) => w.schedule.some((s) => s.workdays !== '12345')) && <> <span className="legend off" /> arbeitet nicht (Teilzeit) / nicht verfügbar</>}{me.role === 'chef' && <> · <strong className="neg">!</strong> AU ausstehend</>}
      </p>
    </Card>
  );
}
