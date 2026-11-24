import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, eur, hrs, isPriv, localISODate, type Customer, type Group, type Me, type User } from '../api';
import { Card } from '../ui';

interface Summary { groups: Group[]; totals: { hours: number; billableHours: number; revenueCents: number } }
interface Bal { userName: string; workingDays: number; absenceDays: number; targetHours: number; actualHours: number; balanceHours: number }

export function ReportsPage({ me }: { me: Me }) {
  const now = new Date();
  const [from, setFrom] = useState(localISODate(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(localISODate(new Date(now.getFullYear(), now.getMonth() + 1, 0)));
  const [groupBy, setGroupBy] = useState('project');
  const [userId, setUserId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const priv = isPriv(me);

  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users'), enabled: priv });
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/customers') });
  const qs = new URLSearchParams({ from, to, groupBy, ...(userId && { userId }), ...(customerId && { customerId }) });
  const summary = useQuery({ queryKey: ['summary', qs.toString()], queryFn: () => api<Summary>(`/reports/summary?${qs}`) });

  const [y, m] = from.split('-').map(Number) as [number, number];
  const bal = useQuery({
    queryKey: ['bal', y, m, userId],
    queryFn: () => api<Bal>(`/reports/balance?year=${y}&month=${m}${userId ? `&userId=${userId}` : ''}`),
  });

  return (
    <>
      <Card title="Auswertung">
        <div className="row wrap">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
            <option value="project">nach Projekt</option>
            <option value="customer">nach Kunde</option>
            {priv && <option value="user">nach Mitarbeiter</option>}
            <option value="day">nach Tag</option>
          </select>
          <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="">Alle Kunden</option>
            {customers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {priv && (
            <select value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Alle Mitarbeiter</option>
              {users.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          )}
          <a className="btn" href={`/api/reports/csv?${qs}`}>CSV-Export</a>
        </div>
        <table>
          <thead>
            <tr><th>Gruppe</th><th className="num">Stunden</th><th className="num">davon abrechenbar</th>{priv && <th className="num">Umsatz</th>}</tr>
          </thead>
          <tbody>
            {summary.data?.groups.map((g) => (
              <tr key={g.key}>
                <td>{g.label} {g.sub && <span className="muted">{g.sub}</span>}</td>
                <td className="num">{hrs(g.hours)}</td>
                <td className="num">{hrs(g.billableHours)}</td>
                {priv && <td className="num">{eur(g.revenueCents)}</td>}
              </tr>
            ))}
            {summary.data?.groups.length === 0 && <tr><td colSpan={4} className="muted">Keine Daten im Zeitraum.</td></tr>}
          </tbody>
          {summary.data && (
            <tfoot>
              <tr><th>Summe</th><th className="num">{hrs(summary.data.totals.hours)}</th><th className="num">{hrs(summary.data.totals.billableHours)}</th>{priv && <th className="num">{eur(summary.data.totals.revenueCents)}</th>}</tr>
            </tfoot>
          )}
        </table>
      </Card>

      {bal.data && (
        <Card title={`Soll/Ist ${String(m).padStart(2, '0')}/${y} – ${bal.data.userName}`}>
          <div className="grid3">
            <div><div className="muted">Soll</div><div className="big">{hrs(bal.data.targetHours)} h</div><div className="muted small">{bal.data.workingDays} Arbeitstage, davon {bal.data.absenceDays} abwesend</div></div>
            <div><div className="muted">Ist</div><div className="big">{hrs(bal.data.actualHours)} h</div></div>
            <div><div className="muted">Saldo</div><div className={`big ${bal.data.balanceHours < 0 ? 'neg' : 'pos'}`}>{bal.data.balanceHours > 0 ? '+' : ''}{hrs(bal.data.balanceHours)} h</div></div>
          </div>
        </Card>
      )}
    </>
  );
}
