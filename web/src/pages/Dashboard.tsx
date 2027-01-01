import { useQuery } from '@tanstack/react-query';
import { CalendarDays, Clock, Palmtree, TrendingUp, UserCheck } from 'lucide-react';
import { Link } from 'react-router';
import { api, hasNoSchedule, dateDE, hm, isPriv, localISODate, netHours, signed, typeLabel, type Absence, type Balance, type Entry, type Me, type Overtime, type User } from '../api';
import { TeamCalendar } from '../components/TeamCalendar';
import { GreyedValue } from '../components/NoBinding';
import { Logo } from '../Logo';
import { ComplianceList } from '../components/ComplianceList';
import { Card } from '../ui';
import { AttendanceExport } from '../components/AttendanceExport';

const mondayOf = (d: Date) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
};
const greeting = () => { const h = new Date().getHours(); return h < 11 ? 'Guten Morgen' : h < 18 ? 'Guten Tag' : 'Guten Abend'; };
const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

export function DashboardPage({ me }: { me: Me }) {
  const now = new Date();
  const today = localISODate(now);
  const weekStart = mondayOf(now);
  const weekEnd = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 7);
  const priv = isPriv(me);

  const week = useQuery({ queryKey: ['entries', 'dash', today], queryFn: () => api<Entry[]>(`/time/entries?from=${weekStart.toISOString()}&to=${weekEnd.toISOString()}`) });
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const month = useQuery({ queryKey: ['entries', 'dash-month', today.slice(0, 7)], queryFn: () => api<Entry[]>(`/time/entries?from=${monthStart.toISOString()}&to=${monthEnd.toISOString()}`) });
  const balance = useQuery({ queryKey: ['balance', now.getFullYear(), me.id], queryFn: () => api<Balance>(`/absences/balance?year=${now.getFullYear()}`) });
  const overtime = useQuery({ queryKey: ['overtime', ''], queryFn: () => api<Overtime>('/reports/overtime') });
  const team = useQuery({ queryKey: ['team', 'today', today], queryFn: () => api<Absence[]>(`/absences/team?from=${today}&to=${today}`) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });

  const entries = week.data ?? [];
  const myHours = users.data?.find((u) => u.id === me.id);
  const perDay = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
    const id = localISODate(d);
    return { id, hours: entries.filter((e) => localISODate(new Date(e.startedAt)) === id).reduce((s, e) => s + netHours(e), 0) };
  });
  const weekH = perDay.reduce((s, d) => s + d.hours, 0);
  const todayH = perDay.find((d) => d.id === today)?.hours ?? 0;
  const noSoll = hasNoSchedule(myHours ?? {}); // arbeitet nie / keine Anstellung: kein Soll, kein Überstundenkonto, kein Urlaub
  const noBind = me.timeBinding === false; // ohne Zeitbindung (Provision): kein Soll, keine Überstunden
  const monthlyQuota = noBind ? null : (myHours?.monthlyHours ?? null); // Monatskontingent statt Wochenstunden
  const target = myHours?.weeklyHours ?? 40;
  const monthH = (month.data ?? []).reduce((s, e) => s + netHours(e), 0);
  const pct = monthlyQuota != null ? Math.min(100, Math.round((monthH / (monthlyQuota || 1)) * 100)) : Math.min(100, Math.round((weekH / (target || 1)) * 100));
  return (
    <>
      <Card>
        <div className="hello row wrap" style={{ marginBottom: 0 }}>
          <Logo variant="mark" className="watermark" />
          <div className="grow">
            <h2 style={{ fontSize: '1.4rem' }}>{greeting()}, {me.name.split(' ')[0]}!</h2>
            <p className="muted" style={{ margin: '0.2rem 0 0' }}>{noSoll || noBind ? <>Heute {hm(todayH)} h erfasst · diese Woche {hm(weekH)} h.</> : monthlyQuota != null ? <>Heute {hm(todayH)} h erfasst · diesen Monat {hm(monthH)} von {monthlyQuota.toLocaleString('de-DE')} h.</> : <>Heute {hm(todayH)} h erfasst · diese Woche {hm(weekH)} von {target} h.</>}</p>
          </div>
          <AttendanceExport me={me} />
          <Link className="btn primary" to="/zeit"><Clock size={17} /> Zeit erfassen</Link>
        </div>
      </Card>

      <div className="grid3">
        <div className="card stat">
          <span className="ico"><Clock size={19} /></span>
          <span className="muted">Heute</span>
          <span className="big">{hm(todayH)} h</span>
        </div>
        <div className="card stat">
          <span className="ico green"><CalendarDays size={19} /></span>
          <span className="muted">{noBind ? 'Diese Woche' : monthlyQuota != null ? `Dieser Monat · Kontingent ${monthlyQuota.toLocaleString('de-DE')} h` : `Diese Woche · Soll ${target} h`}</span>
          <span className="big">{hm(monthlyQuota != null ? monthH : weekH)} h</span>
          {!noBind && <div className="progress"><i style={{ width: `${pct}%` }} /></div>}
        </div>
        {!noSoll && <>
        <div className={`card stat ${noBind ? 'nb-greyed' : ''}`}>
          <span className="ico amber"><TrendingUp size={19} /></span>
          <span className="muted">Überstundenkonto</span>
          {noBind ? <span className="big"><GreyedValue /></span> : <span className={`big ${overtime.data && overtime.data.balanceHours < 0 ? 'neg' : 'pos'}`}>{overtime.data ? `${signed(overtime.data.balanceHours)} h` : '–'}</span>}
        </div>
        <div className="card stat">
          <span className="ico dark"><Palmtree size={19} /></span>
          <span className="muted">Resturlaub {now.getFullYear()}</span>
          <span className="big">{balance.data?.remaining ?? '–'} <span className="muted" style={{ fontSize: '1rem', fontWeight: 500 }}>Tage</span></span>
        </div>
        </>}
      </div>

      <TeamCalendar me={me} />

      <div className="grid2">
        <Card title="Meine Zeiten prüfen">
          <p className="muted small" style={{ marginTop: 0 }}>Pausen und Arbeitszeiten der letzten 30 Tage nach dem Arbeitszeitgesetz.</p>
          <ComplianceList days={30} userId={me.id} />
        </Card>

        <Card title="Heute abwesend">
          {team.data?.length === 0 && <div className="empty"><UserCheck size={30} /><span>Niemand ist heute abwesend.</span></div>}
          <ul className="list">
            {team.data?.map((a) => (
              <li key={a.id}>
                <span className="avatar sm">{initials(a.userName)}</span><strong>{a.userName}</strong>
                <span className={`badge ${a.type === 'vacation' ? 'approved' : 'rejected'}`}>{a.type === 'other' && a.userId !== me.id && !priv ? 'Abwesend' : typeLabel[a.type]}</span>
                <span className="spacer" /><span className="muted small">bis {dateDE(a.endDate)}</span>
              </li>
            ))}
          </ul>
        </Card>

      </div>
    </>
  );
}
