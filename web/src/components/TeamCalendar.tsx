import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Users } from 'lucide-react';
import { useState } from 'react';
import { absenceBadge, api, isoWeekday, localISODate, typeLabel, workdaysOn, type Absence, type Holiday, type Me, type User, type UserWorkdays } from '../api';
import { Card } from '../ui';

const dayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** Monatsübersicht aller Kollegen mit Feiertagen des eigenen Bundeslandes */
export function TeamCalendar({ me }: { me: Me }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const y = month.getFullYear();
  const m = month.getMonth();
  const last = new Date(y, m + 1, 0).getDate();
  const today = localISODate(new Date());
  const id = (d: number) => iso(y, m, d);

  const team = useQuery({ queryKey: ['team', y, m], queryFn: () => api<Absence[]>(`/absences/team?from=${id(1)}&to=${id(last)}`) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'active'>[]>('/users') });
  const wdQ = useQuery({ queryKey: ['workdays'], queryFn: () => api<UserWorkdays[]>('/users/workdays'), staleTime: 60_000 });
  const wdBy = new Map((wdQ.data ?? []).map((w) => [w.userId, w]));
  const holidays = useQuery({ queryKey: ['holidays', y, me.state], queryFn: () => api<Holiday[]>(`/holidays?year=${y}&state=${me.state}`) });
  const hol = new Map((holidays.data ?? []).map((h) => [h.date, h.name]));
  const rows = (users.data ?? []).filter((u) => u.active);

  return (
    <Card
      title="Team: wer ist wann da?"
      actions={
        <div className="seg">
          <button type="button" aria-label="Vorheriger Monat" onClick={() => setMonth(new Date(y, m - 1, 1))}><ChevronLeft size={17} /></button>
          <button type="button" style={{ cursor: 'default', minWidth: '9.5rem', justifyContent: 'center', textTransform: 'capitalize' }}>{month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</button>
          <button type="button" aria-label="Nächster Monat" onClick={() => setMonth(new Date(y, m + 1, 1))}><ChevronRight size={17} /></button>
        </div>
      }
    >
      <div className="scroll">
        <table className="cal">
          <thead>
            <tr>
              <th><span className="sr-only">Mitarbeiter</span></th>
              {Array.from({ length: last }, (_, i) => {
                const d = i + 1;
                const wd = new Date(y, m, d).getDay();
                return <th key={d} className={`${wd === 0 || wd === 6 ? 'we' : ''} ${hol.has(id(d)) ? 'hol' : ''} ${id(d) === today ? 'today' : ''}`} title={hol.get(id(d))}>{d}<br /><small>{dayNames[wd]}</small></th>;
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <th className="who"><span><i className="avatar sm">{initials(u.name)}</i>{u.name}</span></th>
                {Array.from({ length: last }, (_, i) => {
                  const d = id(i + 1);
                  const a = (team.data ?? []).find((x) => x.userId === u.id && x.startDate <= d && x.endDate >= d);
                  const wd = new Date(y, m, i + 1).getDay();
                  // Teilzeit: Wochentage, an denen die Person nicht arbeitet (Mo–Fr), sind „frei“ – keine Abwesenheit
                  const off = wd !== 0 && wd !== 6 && !workdaysOn(wdBy.get(u.id), d).has(isoWeekday(new Date(y, m, i + 1)));
                  const needAU = !off && !!a?.sickNote?.required && !a.sickNote.confirmed;
                  const title = off ? 'arbeitet nicht (Teilzeit)' : a ? `${a.type === 'other' && a.userId !== me.id && me.role !== 'chef' ? 'Abwesend' : typeLabel[a.type]} (${absenceBadge(a).label})` : hol.get(d);
                  return <td key={i} className={`${wd === 0 || wd === 6 ? 'we' : ''} ${hol.has(d) ? 'hol' : ''} ${d === today ? 'today' : ''} ${off ? 'off' : a ? `abs ${a.type} ${a.status}` : ''} ${needAU ? 'need' : ''}`} title={title}>{needAU ? '!' : ''}</td>;
                })}
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={last + 1} className="muted"><Users size={16} /> Keine Mitarbeiter</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        <span className="legend abs vacation approved" /> Urlaub <span className="legend abs vacation pending" /> beantragt <span className="legend abs sick approved" /> {me.role === 'chef' ? 'krank / abwesend' : 'abwesend'} <span className="legend hol" /> Feiertag{[...wdBy.values()].some((w) => w.schedule.some((s) => s.workdays !== '12345')) && <> <span className="legend off" /> arbeitet nicht (Teilzeit)</>}{me.role === 'chef' && <> · <strong className="neg">!</strong> AU ausstehend</>}
      </p>
    </Card>
  );
}
