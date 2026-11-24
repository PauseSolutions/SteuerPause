import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { api, eur, hrs, isPriv, localISODate, monthDE, signed, type Customer, type Group, type Me, type Overtime, type User } from '../api';
import { Card, DateField } from '../ui';

interface Summary { groups: Group[]; totals: { hours: number; revenueCents: number } }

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
  const valid = !!from && !!to && to >= from;
  const qs = new URLSearchParams({ from, to, groupBy, ...(userId && { userId }), ...(customerId && { customerId }) });
  const summary = useQuery({ queryKey: ['summary', qs.toString()], enabled: valid, queryFn: () => api<Summary>(`/reports/summary?${qs}`) });
  const overtime = useQuery({ queryKey: ['overtime', userId], queryFn: () => api<Overtime>(`/reports/overtime${userId ? `?userId=${userId}` : ''}`) });

  const groups = summary.data?.groups ?? [];
  const maxH = Math.max(1, ...groups.map((g) => g.hours));
  const maxSaldo = Math.max(1, ...(overtime.data?.months ?? []).map((o) => Math.abs(o.balanceHours)));

  return (
    <>
      <Card title="Auswertung">
        <div className="filters">
          <div className="dfield-wrap"><DateField required value={from} onChange={setFrom} label="Von" /></div>
          <span className="muted">bis</span>
          <div className="dfield-wrap"><DateField required value={to} min={from} onChange={setTo} label="Bis" /></div>
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)} aria-label="Gruppieren nach">
            <option value="project">nach Projekt</option>
            <option value="customer">nach Kunde</option>
            {priv && <option value="user">nach Mitarbeiter</option>}
            <option value="day">nach Tag</option>
          </select>
          <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} aria-label="Kunde">
            <option value="">Alle Kunden</option>
            {customers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {priv && (
            <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Mitarbeiter">
              <option value="">Alle Mitarbeiter</option>
              {users.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          )}
          <span className="spacer" />
          <a className="btn" href={`/api/reports/csv?${qs}`}><Download size={16} /> CSV-Export</a>
        </div>

        {summary.data && (
          <div className="kpis">
            <div className="kpi"><div className="muted small">Stunden</div><div className="big">{hrs(summary.data.totals.hours)}</div></div>
            {priv && <div className="kpi"><div className="muted small">Umsatz</div><div className="big">{eur(summary.data.totals.revenueCents)}</div></div>}
            <div className="kpi"><div className="muted small">{groupBy === 'day' ? 'Tage mit Einträgen' : groupBy === 'user' ? 'Mitarbeiter' : groupBy === 'customer' ? 'Kunden' : 'Projekte'}</div><div className="big">{groups.length}</div></div>
          </div>
        )}

        <table>
          <thead>
            <tr><th>Gruppe</th><th style={{ width: '38%' }}>Anteil</th><th className="num">Stunden</th>{priv && <th className="num">Umsatz</th>}</tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.key}>
                <td><strong>{g.label}</strong> {g.sub && <span className="muted">{g.sub}</span>}</td>
                <td><div className="hbar"><div className="track"><i style={{ width: `${(g.hours / maxH) * 100}%` }} /></div></div></td>
                <td className="num">{hrs(g.hours)}</td>
                {priv && <td className="num">{eur(g.revenueCents)}</td>}
              </tr>
            ))}
            {summary.data && groups.length === 0 && <tr><td colSpan={4} className="muted">Keine Zeiten im gewählten Zeitraum.</td></tr>}
          </tbody>
          {summary.data && groups.length > 0 && (
            <tfoot>
              <tr><th>Summe</th><th /><th className="num">{hrs(summary.data.totals.hours)}</th>{priv && <th className="num">{eur(summary.data.totals.revenueCents)}</th>}</tr>
            </tfoot>
          )}
        </table>
      </Card>

      {overtime.data && (
        <Card title={`Überstundenkonto – ${overtime.data.userName}`}>
          <div className="kpis">
            <div className="kpi"><div className="muted small">Kontostand heute</div><div className={`big ${overtime.data.balanceHours < 0 ? 'neg' : 'pos'}`}>{signed(overtime.data.balanceHours)} h</div></div>
            <div className="kpi"><div className="muted small">Anfangssaldo</div><div className="big">{signed(overtime.data.openingHours)} h</div></div>
          </div>
          <table>
            <thead><tr><th>Monat</th><th className="num">Arbeitstage</th><th className="num">Abwesend</th><th className="num">Soll</th><th className="num">Ist</th><th>Saldo</th><th className="num">Konto</th></tr></thead>
            <tbody>
              {[...overtime.data.months].reverse().map((o) => (
                <tr key={o.month}>
                  <td style={{ textTransform: 'capitalize' }}>{monthDE(o.month)}</td><td className="num">{o.workingDays}</td><td className="num">{o.absenceDays}</td>
                  <td className="num">{hrs(o.targetHours)}</td><td className="num">{hrs(o.actualHours)}</td>
                  <td className={o.balanceHours < 0 ? 'neg' : 'pos'}>
                    <span className={`mini ${o.balanceHours < 0 ? 'neg' : ''}`} style={{ width: `${Math.max(3, (Math.abs(o.balanceHours) / maxSaldo) * 64)}px` }} /> {signed(o.balanceHours)}
                  </td>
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
