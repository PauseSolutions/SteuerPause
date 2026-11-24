import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, CalendarOff, Clock, Palmtree, ShieldAlert, Thermometer, TrendingUp, UserCheck } from 'lucide-react';
import { Link } from 'react-router';
import { absenceBadge, api, parseWorkdays, isoWeekday as isoDow, workdaysLabel, dateDE, hm, isPriv, localISODate, netHours, signed, statusLabel, typeLabel, type Absence, type Balance, type Entry, type Holiday, type Me, type Overtime, type SickTodo, type User } from '../api';
import { TeamCalendar } from '../components/TeamCalendar';
import { Logo } from '../Logo';
import { ComplianceList } from '../components/ComplianceList';
import { Card } from '../ui';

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
  const holidays = useQuery({ queryKey: ['holidays', now.getFullYear(), me.state], queryFn: () => api<Holiday[]>(`/holidays?year=${now.getFullYear()}&state=${me.state}`) });
  const mine = useQuery({ queryKey: ['absences', 'dash', now.getFullYear()], queryFn: () => api<Absence[]>(`/absences?year=${now.getFullYear()}`) });
  const pending = useQuery({ queryKey: ['pending'], queryFn: () => api<Absence[]>('/absences?all=true&status=pending'), enabled: priv });
  const sick = useQuery({ queryKey: ['sicknotes'], queryFn: () => api<SickTodo[]>('/absences/sick-notes'), enabled: priv });

  const entries = week.data ?? [];
  const myHours = users.data?.find((u) => u.id === me.id);
  const myDays = parseWorkdays(myHours?.workdays); // Teilzeit: nur diese Wochentage haben Soll
  const perDay = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
    const id = localISODate(d);
    return { id, off: d.getDay() !== 0 && d.getDay() !== 6 && !myDays.has(isoDow(d)), label: d.toLocaleDateString('de-DE', { weekday: 'short' }), hours: entries.filter((e) => localISODate(new Date(e.startedAt)) === id).reduce((s, e) => s + netHours(e), 0) };
  });
  const weekH = perDay.reduce((s, d) => s + d.hours, 0);
  const todayH = perDay.find((d) => d.id === today)?.hours ?? 0;
  const monthlyQuota = myHours?.monthlyHours ?? null; // Monatskontingent statt Wochenstunden
  const target = myHours?.weeklyHours ?? 40;
  const daily = monthlyQuota != null ? 0 : target / Math.max(1, myDays.size);
  const monthH = (month.data ?? []).reduce((s, e) => s + netHours(e), 0);
  const maxH = Math.max(daily * 1.25, ...perDay.map((d) => d.hours), 1);
  const pct = monthlyQuota != null ? Math.min(100, Math.round((monthH / (monthlyQuota || 1)) * 100)) : Math.min(100, Math.round((weekH / (target || 1)) * 100));
  // Meine Anträge: offene immer, genehmigte/abgelehnte solange sie noch nicht vorbei sind (Storniertes blenden wir aus)
  const myRequests = (mine.data ?? [])
    .filter((a) => a.status !== 'cancelled' && (a.status === 'pending' || a.endDate >= today))
    .sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1) || a.startDate.localeCompare(b.startDate))
    .slice(0, 6);
  const countOf = (st: string) => (mine.data ?? []).filter((a) => a.type !== 'sick' && a.status === st && (st === 'pending' || a.endDate >= today)).length;
  const sickCount = (mine.data ?? []).filter((a) => a.type === 'sick' && a.status === 'approved' && a.endDate >= today).length;
  const typeIcon = { vacation: Palmtree, sick: Thermometer, other: CalendarOff } as const;
  const nextHolidays = (holidays.data ?? []).filter((h) => h.date >= today).slice(0, 4);

  return (
    <>
      <Card>
        <div className="hello row wrap" style={{ marginBottom: 0 }}>
          <Logo variant="mark" className="watermark" />
          <div className="grow">
            <h2 style={{ fontSize: '1.4rem' }}>{greeting()}, {me.name.split(' ')[0]}!</h2>
            <p className="muted" style={{ margin: '0.2rem 0 0' }}>{monthlyQuota != null ? <>Heute {hm(todayH)} h erfasst · diesen Monat {hm(monthH)} von {monthlyQuota.toLocaleString('de-DE')} h.</> : <>Heute {hm(todayH)} h erfasst · diese Woche {hm(weekH)} von {target} h.</>}</p>
          </div>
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
          <span className="muted">{monthlyQuota != null ? `Dieser Monat · Kontingent ${monthlyQuota.toLocaleString('de-DE')} h` : `Diese Woche · Soll ${target} h`}</span>
          <span className="big">{hm(monthlyQuota != null ? monthH : weekH)} h</span>
          <div className="progress"><i style={{ width: `${pct}%` }} /></div>
        </div>
        <div className="card stat">
          <span className="ico amber"><TrendingUp size={19} /></span>
          <span className="muted">Überstundenkonto</span>
          <span className={`big ${overtime.data && overtime.data.balanceHours < 0 ? 'neg' : 'pos'}`}>{overtime.data ? `${signed(overtime.data.balanceHours)} h` : '–'}</span>
        </div>
        <div className="card stat">
          <span className="ico dark"><Palmtree size={19} /></span>
          <span className="muted">Resturlaub {now.getFullYear()}</span>
          <span className="big">{balance.data?.remaining ?? '–'} <span className="muted" style={{ fontSize: '1rem', fontWeight: 500 }}>Tage</span></span>
        </div>
      </div>

      <TeamCalendar me={me} />

      <div className="grid2">
        <Card title="Diese Woche">
          <div className="week-bars">
            {perDay.map((d) => (
              <div key={d.id} className={`wb ${d.id === today ? 'today' : ''} ${d.off ? 'off' : ''}`} title={d.off ? 'arbeitet nicht (Teilzeit)' : undefined}>
                <div className="track">
                  <i style={{ height: `${(d.hours / maxH) * 100}%` }} />
                  {daily > 0 && !d.off && <em style={{ bottom: `${(daily / maxH) * 100}%` }} title={`Tagessoll ${hm(daily)} h`} />}
                </div>
                <strong>{d.hours ? hm(d.hours) : d.off ? 'frei' : '–'}</strong>
                <span>{d.label}</span>
              </div>
            ))}
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>{daily > 0 ? `Gestrichelte Linie = Tagessoll (${hm(daily)} h)${myDays.size < 5 ? ` · du arbeitest ${workdaysLabel(myHours?.workdays)}` : ''}` : 'Dein Soll ist ein Monatskontingent – die Verteilung auf die Tage ist frei.'}</p>
        </Card>

        <Card title="Meine Anträge" actions={<Link className="link" to="/abwesenheiten">Alle ansehen <ArrowRight size={13} style={{ verticalAlign: -2 }} /></Link>}>
          <div className="row wrap" style={{ marginBottom: '0.7rem' }}>
            <span className="badge pending">{countOf('pending')} offen</span>
            <span className="badge approved">{countOf('approved')} genehmigt</span>
            <span className="badge rejected">{countOf('rejected')} abgelehnt</span>
            {sickCount > 0 && <span className="badge rejected">{sickCount} krank gemeldet</span>}
          </div>
          {myRequests.length === 0 && <div className="empty"><CalendarOff size={30} /><span>Keine aktuellen Anträge.</span></div>}
          <ul className="list">
            {myRequests.map((a) => {
              const Icon = typeIcon[a.type];
              return (
                <li key={a.id}>
                  <Icon size={17} className="muted" />
                  <span style={{ minWidth: 0 }}>
                    <strong>{typeLabel[a.type]}</strong> <span className="muted">{a.startDate === a.endDate ? dateDE(a.startDate) : `${dateDE(a.startDate)} – ${dateDE(a.endDate)}`} · {a.days.toLocaleString('de-DE')} {a.days === 1 ? 'Tag' : 'Tage'}</span>
                    {a.status === 'rejected' && a.decisionNote && <span className="req-sub neg" style={{ display: 'block' }}>Begründung: {a.decisionNote}</span>}
                  </span>
                  <span className="spacer" />
                  <span className={`badge ${absenceBadge(a).cls}`}>{absenceBadge(a).label}</span>
                </li>
              );
            })}
          </ul>
        </Card>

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

        {priv && (
          <Card title="Zu erledigen" actions={<Link className="link" to="/genehmigungen">Alle ansehen <ArrowRight size={13} style={{ verticalAlign: -2 }} /></Link>}>
            {!pending.data?.length && !sick.data?.length && <div className="empty"><UserCheck size={30} /><span>Nichts offen.</span></div>}
            <ul className="list">
              {sick.data?.slice(0, 4).map((t) => (
                <li key={t.absenceId}><span className="avatar sm">{initials(t.userName)}</span><strong>{t.userName}</strong><span className="badge rejected"><ShieldAlert size={12} /> AU ausstehend</span><span className="spacer" /><span className="muted small">{t.calendarDays} Tage</span></li>
              ))}
              {pending.data?.slice(0, 4).map((a) => (
                <li key={a.id}><span className="avatar sm">{initials(a.userName)}</span><strong>{a.userName}</strong><span className="muted">{typeLabel[a.type]} · {a.days} Tage</span><span className="spacer" /><span className="muted small">{dateDE(a.startDate)}</span></li>
              ))}
            </ul>
          </Card>
        )}

        <Card title="Nächste Feiertage">
          <ul className="list">
            {nextHolidays.map((h) => <li key={h.date + h.name}><CalendarDays size={17} className="muted" /><strong>{h.name}</strong><span className="spacer" /><span className="muted">{dateDE(h.date)}</span></li>)}
            {nextHolidays.length === 0 && <li className="muted">Dieses Jahr keine weiteren Feiertage.</li>}
          </ul>
        </Card>
      </div>
    </>
  );
}
