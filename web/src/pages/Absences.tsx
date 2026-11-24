import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, dateDE, localISODate, statusLabel, typeLabel, type Absence, type AbsenceType, type Balance, type Holiday, type Me, type User } from '../api';
import { Card, ErrorMsg, Field, formData, post, useApiMutation } from '../ui';

const dayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

export function AbsencesPage({ me }: { me: Me }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [from, setFrom] = useState(localISODate(new Date()));
  const [to, setTo] = useState(localISODate(new Date()));
  const [half, setHalf] = useState(false);

  const balance = useQuery({ queryKey: ['balance', year], queryFn: () => api<Balance>(`/absences/balance?year=${year}`) });
  const mine = useQuery({ queryKey: ['absences', 'mine', year], queryFn: () => api<Absence[]>(`/absences?year=${year}`) });
  const preview = useQuery({
    queryKey: ['preview', from, to, half],
    queryFn: () => api<{ days: number }>(`/absences/preview?from=${from}&to=${to}&halfDay=${half}`),
    enabled: !!from && !!to && to >= from,
  });

  const keys = [['absences'], ['balance'], ['team'], ['pending']];
  const create = useApiMutation((v: object) => post('/absences', v), keys);
  const cancel = useApiMutation((id: string) => post(`/absences/${id}/cancel`), keys);

  return (
    <>
      <div className="grid3">
        <Stat label={`Anspruch ${year}`} value={balance.data ? balance.data.entitlement + balance.data.carryover : '–'} hint={balance.data?.carryover ? `inkl. ${balance.data.carryover} Resturlaub Vorjahr` : undefined} />
        <Stat label="Genommen / beantragt" value={balance.data ? `${balance.data.taken} / ${balance.data.pending}` : '–'} />
        <Stat label="Verbleibend" value={balance.data?.remaining ?? '–'} strong />
      </div>

      <Card title="Abwesenheit beantragen" actions={<YearPicker year={year} setYear={setYear} />}>
        <form
          className="row wrap"
          onSubmit={(e) => {
            const f = formData(e);
            create.mutate({ type: f.type, startDate: f.from, endDate: f.to, halfDay: half, note: f.note || null });
          }}
        >
          <select name="type" defaultValue="vacation">
            {(Object.keys(typeLabel) as AbsenceType[]).map((t) => <option key={t} value={t}>{typeLabel[t]}</option>)}
          </select>
          <input name="from" type="date" required value={from} onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} />
          <input name="to" type="date" required value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          <label className="check"><input type="checkbox" checked={half} onChange={(e) => setHalf(e.target.checked)} disabled={from !== to} /> halber Tag</label>
          <input name="note" placeholder="Notiz (optional)" className="grow" />
          <button className="btn primary">Beantragen</button>
        </form>
        <p className="muted">
          {preview.data ? <>Das sind <strong>{preview.data.days}</strong> Arbeitstag(e) (ohne Wochenenden und Feiertage in {me.state}).</> : ' '}
        </p>
        <ErrorMsg error={create.error} />
      </Card>

      <Card title={`Meine Abwesenheiten ${year}`}>
        <table>
          <thead><tr><th>Zeitraum</th><th>Art</th><th className="num">Tage</th><th>Status</th><th /></tr></thead>
          <tbody>
            {(mine.data ?? []).map((a) => (
              <tr key={a.id}>
                <td>{dateDE(a.startDate)}{a.endDate !== a.startDate && ` – ${dateDE(a.endDate)}`}{a.halfDay && ' (halber Tag)'}{a.note && <div className="muted">{a.note}</div>}</td>
                <td>{typeLabel[a.type]}</td>
                <td className="num">{a.days}</td>
                <td><span className={`badge ${a.status}`}>{statusLabel[a.status]}</span>{a.decisionNote && <div className="muted">{a.decisionNote}</div>}</td>
                <td>{(a.status === 'pending' || a.status === 'approved') && <button className="link danger" onClick={() => confirm('Wirklich stornieren?') && cancel.mutate(a.id)}>Stornieren</button>}</td>
              </tr>
            ))}
            {mine.data?.length === 0 && <tr><td colSpan={5} className="muted">Keine Einträge.</td></tr>}
          </tbody>
        </table>
        <ErrorMsg error={cancel.error} />
      </Card>

      <TeamCalendar me={me} />
    </>
  );
}

const Stat = ({ label, value, hint, strong }: { label: string; value: React.ReactNode; hint?: string; strong?: boolean }) => (
  <div className={`card stat ${strong ? 'strong' : ''}`}>
    <div className="muted">{label}</div>
    <div className="big">{value}</div>
    {hint && <div className="muted small">{hint}</div>}
  </div>
);

export const YearPicker = ({ year, setYear }: { year: number; setYear: (y: number) => void }) => (
  <div className="row">
    <button className="btn" onClick={() => setYear(year - 1)}>‹</button>
    <strong>{year}</strong>
    <button className="btn" onClick={() => setYear(year + 1)}>›</button>
  </div>
);

/** Monatsübersicht aller Kollegen mit Feiertagen des eigenen Bundeslandes */
function TeamCalendar({ me }: { me: Me }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const y = month.getFullYear();
  const m = month.getMonth();
  const last = new Date(y, m + 1, 0).getDate();
  const iso = (d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

  const team = useQuery({ queryKey: ['team', y, m], queryFn: () => api<Absence[]>(`/absences/team?from=${iso(1)}&to=${iso(last)}`) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<Pick<User, 'id' | 'name' | 'active'>[]>('/users') });
  const holidays = useQuery({ queryKey: ['holidays', y, me.state], queryFn: () => api<Holiday[]>(`/holidays?year=${y}&state=${me.state}`) });
  const hol = new Map((holidays.data ?? []).map((h) => [h.date, h.name]));

  const rows = (users.data ?? []).filter((u) => u.active);
  return (
    <Card
      title="Teamkalender"
      actions={
        <div className="row">
          <button className="btn" onClick={() => setMonth(new Date(y, m - 1, 1))}>‹</button>
          <strong>{month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</strong>
          <button className="btn" onClick={() => setMonth(new Date(y, m + 1, 1))}>›</button>
        </div>
      }
    >
      <div className="scroll">
        <table className="cal">
          <thead>
            <tr>
              <th />
              {Array.from({ length: last }, (_, i) => {
                const d = i + 1;
                const wd = new Date(y, m, d).getDay();
                return <th key={d} className={`${wd === 0 || wd === 6 ? 'we' : ''} ${hol.has(iso(d)) ? 'hol' : ''}`} title={hol.get(iso(d))}>{d}<br /><small>{dayNames[wd]}</small></th>;
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <th className="who">{u.name}</th>
                {Array.from({ length: last }, (_, i) => {
                  const d = iso(i + 1);
                  const a = (team.data ?? []).find((x) => x.userId === u.id && x.startDate <= d && x.endDate >= d);
                  const wd = new Date(y, m, i + 1).getDay();
                  return <td key={i} className={`${wd === 0 || wd === 6 ? 'we' : ''} ${hol.has(d) ? 'hol' : ''} ${a ? `abs ${a.type} ${a.status}` : ''}`} title={a ? `${typeLabel[a.type]} (${statusLabel[a.status]})` : hol.get(d)} />;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        <span className="legend abs vacation approved" /> Urlaub <span className="legend abs vacation pending" /> beantragt <span className="legend abs sick approved" /> krank <span className="legend abs other approved" /> abwesend <span className="legend hol" /> Feiertag ({me.state})
      </p>
    </Card>
  );
}
