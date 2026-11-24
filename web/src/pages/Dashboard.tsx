import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, Clock, Palmtree, TrendingUp, UserCheck } from 'lucide-react';
import { Link } from 'react-router';
import { api, dateDE, hrs, isPriv, localISODate, signed, typeLabel, type Absence, type Balance, type Entry, type Holiday, type Me, type Overtime, type User } from '../api';
import { Card } from '../ui';

const mondayOf = (d: Date) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
};
const greeting = () => { const h = new Date().getHours(); return h < 11 ? 'Guten Morgen' : h < 18 ? 'Guten Tag' : 'Guten Abend'; };

export function DashboardPage({ me }: { me: Me }) {
  const now = new Date();
  const today = localISODate(now);
  const weekStart = mondayOf(now);
  const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 7);

  const week = useQuery({ queryKey: ['entries', 'dash', today], queryFn: () => api<Entry[]>(`/time/entries?from=${weekStart.toISOString()}&to=${weekEnd.toISOString()}`) });
  const running = useQuery({ queryKey: ['running'], queryFn: () => api<Entry | null>('/time/running') });
  const balance = useQuery({ queryKey: ['balance', now.getFullYear()], queryFn: () => api<Balance>(`/absences/balance?year=${now.getFullYear()}`) });
  const overtime = useQuery({ queryKey: ['overtime', ''], queryFn: () => api<Overtime>('/reports/overtime') });
  const team = useQuery({ queryKey: ['team', 'today', today], queryFn: () => api<Absence[]>(`/absences/team?from=${today}&to=${today}`) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const holidays = useQuery({ queryKey: ['holidays', now.getFullYear(), me.state], queryFn: () => api<Holiday[]>(`/holidays?year=${now.getFullYear()}&state=${me.state}`) });
  const pending = useQuery({ queryKey: ['pending'], queryFn: () => api<Absence[]>('/absences?all=true&status=pending'), enabled: isPriv(me) });

  const hoursOf = (e: Entry) => ((e.endedAt ? new Date(e.endedAt).getTime() : Date.now()) - new Date(e.startedAt).getTime()) / 3_600_000;
  const entries = week.data ?? [];
  const weekH = entries.reduce((s, e) => s + hoursOf(e), 0);
  const todayH = entries.filter((e) => localISODate(new Date(e.startedAt)) === today).reduce((s, e) => s + hoursOf(e), 0);
  const target = users.data?.find((u) => u.id === me.id)?.weeklyHours ?? 40;
  const pct = Math.min(100, Math.round((weekH / (target || 1)) * 100));
  const nextHolidays = (holidays.data ?? []).filter((h) => h.date >= today).slice(0, 4);

  return (
    <>
      <Card>
        <div className="row wrap">
          <div className="grow">
            <h2 style={{ fontSize: '1.35rem' }}>{greeting()}, {me.name.split(' ')[0]} 👋</h2>
            <p className="muted" style={{ margin: '0.2rem 0 0' }}>
              {running.data ? <><span className="pulse" />Timer läuft: {running.data.customerName} › {running.data.projectName}</> : 'Kein Timer aktiv.'}
            </p>
          </div>
          <Link className="btn primary" to="/zeit"><Clock size={17} /> Zeit erfassen</Link>
        </div>
      </Card>

      <div className="grid3">
        <div className="card stat">
          <span className="ico"><Clock size={19} /></span>
          <span className="muted">Heute</span>
          <span className="big">{hrs(todayH)} h</span>
        </div>
        <div className="card stat">
          <span className="ico green"><CalendarDays size={19} /></span>
          <span className="muted">Diese Woche · Soll {target} h</span>
          <span className="big">{hrs(weekH)} h</span>
          <div className="progress"><i style={{ width: `${pct}%` }} /></div>
        </div>
        <div className="card stat">
          <span className="ico amber"><TrendingUp size={19} /></span>
          <span className="muted">Überstundenkonto</span>
          <span className={`big ${overtime.data && overtime.data.balanceHours < 0 ? 'neg' : 'pos'}`}>{overtime.data ? `${signed(overtime.data.balanceHours)} h` : '–'}</span>
        </div>
        <div className="card stat">
          <span className="ico red"><Palmtree size={19} /></span>
          <span className="muted">Resturlaub {now.getFullYear()}</span>
          <span className="big">{balance.data?.remaining ?? '–'} <span className="muted" style={{ fontSize: '1rem', fontWeight: 500 }}>Tage</span></span>
        </div>
      </div>

      <div className="grid2">
        <Card title="Heute abwesend" actions={<Link className="link" to="/urlaub">Teamkalender <ArrowRight size={13} style={{ verticalAlign: -2 }} /></Link>}>
          {team.data?.length === 0 && <p className="muted">Niemand ist heute abwesend.</p>}
          <ul className="list">
            {team.data?.map((a) => (
              <li key={a.id}><UserCheck size={17} className="muted" /><strong>{a.userName}</strong><span className="muted">{typeLabel[a.type]}</span><span className="spacer" /><span className="muted small">bis {dateDE(a.endDate)}</span></li>
            ))}
          </ul>
        </Card>
        <Card title={`Nächste Feiertage (${me.state})`}>
          <ul className="list">
            {nextHolidays.map((h) => <li key={h.date + h.name}><CalendarDays size={17} className="muted" /><strong>{h.name}</strong><span className="spacer" /><span className="muted">{dateDE(h.date)}</span></li>)}
            {nextHolidays.length === 0 && <li className="muted">Dieses Jahr keine weiteren Feiertage.</li>}
          </ul>
        </Card>
        {isPriv(me) && (
          <Card title="Offene Anträge" actions={<Link className="link" to="/genehmigungen">Alle ansehen <ArrowRight size={13} style={{ verticalAlign: -2 }} /></Link>}>
            {pending.data?.length === 0 && <p className="muted">Keine offenen Anträge. 🎉</p>}
            <ul className="list">
              {pending.data?.slice(0, 5).map((a) => <li key={a.id}><strong>{a.userName}</strong><span className="muted">{typeLabel[a.type]} · {a.days} Tage</span><span className="spacer" /><span className="muted small">{dateDE(a.startDate)}</span></li>)}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
