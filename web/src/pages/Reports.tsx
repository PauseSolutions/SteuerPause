import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, eur, hrs, isPriv, localISODate, monthDE, signed, type Customer, type Group, type Me, type Overtime, type Service, type User } from '../api';
import { Card } from '../ui';

interface Summary { groups: Group[]; totals: { hours: number; billableHours: number; revenueCents: number } }

export function ReportsPage({ me }: { me: Me }) {
  const now = new Date();
  const [from, setFrom] = useState(localISODate(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(localISODate(new Date(now.getFullYear(), now.getMonth() + 1, 0)));
  const [groupBy, setGroupBy] = useState('project');
  const [userId, setUserId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const priv = isPriv(me);

  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users'), enabled: priv });
  const services = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/services') });
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api<Customer[]>('/customers') });
  const qs = new URLSearchParams({ from, to, groupBy, ...(userId && { userId }), ...(customerId && { customerId }), ...(serviceId && { serviceId }) });
  const summary = useQuery({ queryKey: ['summary', qs.toString()], queryFn: () => api<Summary>(`/reports/summary?${qs}`) });

  const overtime = useQuery({ queryKey: ['overtime', userId], queryFn: () => api<Overtime>(`/reports/overtime${userId ? `?userId=${userId}` : ''}`) });

  return (
    <>
      <Card title="Auswertung">
        <div className="row wrap">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
            <option value="project">nach Projekt</option>
            <option value="customer">nach Kunde</option>
            <option value="service">nach Leistung</option>
            {priv && <option value="user">nach Mitarbeiter</option>}
            <option value="day">nach Tag</option>
          </select>
          <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="">Alle Kunden</option>
            {customers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            <option value="">Alle Leistungen</option>
            {services.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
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

      {overtime.data && (
        <Card title={`Überstundenkonto – ${overtime.data.userName}`}>
          <div className="grid3">
            <div><div className="muted">Kontostand heute</div><div className={`big ${overtime.data.balanceHours < 0 ? 'neg' : 'pos'}`}>{signed(overtime.data.balanceHours)} h</div></div>
            <div><div className="muted">Anfangssaldo</div><div className="big">{signed(overtime.data.openingHours)} h</div></div>
          </div>
          <table>
            <thead><tr><th>Monat</th><th className="num">Arbeitstage</th><th className="num">Abwesend</th><th className="num">Soll</th><th className="num">Ist</th><th className="num">Saldo</th><th className="num">Konto</th></tr></thead>
            <tbody>
              {[...overtime.data.months].reverse().map((o) => (
                <tr key={o.month}>
                  <td>{monthDE(o.month)}</td><td className="num">{o.workingDays}</td><td className="num">{o.absenceDays}</td>
                  <td className="num">{hrs(o.targetHours)}</td><td className="num">{hrs(o.actualHours)}</td>
                  <td className={`num ${o.balanceHours < 0 ? 'neg' : 'pos'}`}>{signed(o.balanceHours)}</td>
                  <td className="num"><strong>{signed(o.cumulativeHours)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">Soll = Arbeitstage (ohne Wochenenden, Feiertage, betriebliche freie Tage) × Wochenstunden/5 laut Sollzeit-Verlauf, reduziert um genehmigte Abwesenheit. Der laufende Monat zählt bis heute.</p>
        </Card>
      )}
    </>
  );
}
