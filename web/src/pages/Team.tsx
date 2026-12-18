import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Archive, CalendarPlus, ArchiveRestore, Trash2, UserPlus, ChevronLeft, ChevronRight, MapPin, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  absenceBadge, api, hasNoSchedule, dateDE, hm, hoursLabel, isPartTime, workdaysLabel, hrs, issueLabel, localISODate, monthDE, netHours, roleLabel, signed, typeLabel,
  type Absence, type Balance, type Me, type ComplianceIssue, type Entitlement, type Entry, type IssueCode, type Overtime, type Schedule, type SickTodo, type TeamOverview, type User,
} from '../api';
import { ComplianceList } from '../components/ComplianceList';
import { GreyedValue, NoBindingIcon, NoBindingTag } from '../components/NoBinding';
import { Card, ConfirmDialog, ErrorMsg, post, useApiMutation } from '../ui';
import { UserEditor, UserForm } from './admin/Users';
import { useUrlNumber, useUrlParam } from '../urlState';
import { NewAbsenceDialog, YearPicker } from './Absences';

const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
const num = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 1 });
const range = (a: string, b: string) => (a === b ? dateDE(a) : `${dateDE(a)} – ${dateDE(b)}`);
const time = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

/* ====================== Team: Übersicht aller Mitarbeiter ====================== */
export function TeamPage({ me }: { me: Me }) {
  const [creating, setCreating] = useState(false);
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => api<TeamOverview>('/overview/team?months=6') });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const byId = new Map((users.data ?? []).map((u) => [u.id, u]));
  const list = overview.data?.users ?? [];
  const archivedCount = (users.data ?? []).filter((u) => u.archived).length;

  return (
    <>
      <div className="row wrap" style={{ marginBottom: '1rem', justifyContent: 'space-between' }}>
        <p className="muted" style={{ margin: 0 }}>Ein Klick auf einen Mitarbeiter öffnet die persönliche Seite mit allen Informationen: Überblick, Zeiten, Abwesenheiten, Überstunden und Stammdaten.</p>
        <div className="row" style={{ marginLeft: 'auto' }}>
          <Link className="btn" to="/team/archiv"><Archive size={16} /> Archivierte{archivedCount ? ` (${archivedCount})` : ''}</Link>
          <button type="button" className="btn primary" onClick={() => setCreating(true)}><UserPlus size={16} /> Neuer Mitarbeiter</button>
        </div>
      </div>
      {creating && <UserForm key="new" me={me} onClose={() => setCreating(false)} />}
      <div className="team-grid">
        {list.map((u) => {
          const full = byId.get(u.id);
          const bad = u.sickNotesMissing + u.issueCount;
          return (
            <Link key={u.id} to={`/team/${u.id}`} className="team-card">
              <div className="team-card-head">
                <span className="avatar lg">{initials(u.name)}</span>
                <div className="who">
                  <strong>{u.name}</strong>
                  <span className="muted small">{full ? hoursLabel(full) : ''}{full && isPartTime(full.workdays) && !hasNoSchedule(full) ? ` · ${workdaysLabel(full.workdays)}` : ''}</span>
                </div>
              </div>
              <div className="team-card-tags">
                <span className={`badge ${u.role === 'chef' ? 'brand' : ''}`}>{roleLabel[u.role]}</span>
                {u.timeBinding === false && <NoBindingTag />}
                {full && !full.active && <span className="badge cancelled">inaktiv</span>}
                {u.employmentEnd && <span className={`badge ${u.employmentEnd < localISODate(new Date()) ? 'cancelled' : 'pending'}`} title={`Vertragsende ${dateDE(u.employmentEnd)}`}>{u.employmentEnd < localISODate(new Date()) ? 'Vertrag beendet' : `Vertrag endet ${u.employmentEnd.split('-').reverse().join('.')}`}</span>}
              </div>
              {full && hasNoSchedule(full) ? <div className="team-card-stats"><div><span className="muted small">Sollzeit</span><strong>keine</strong></div></div> : <div className="team-card-stats">
                <div>{u.timeBinding === false ? <><span className="muted small">Zeit diesen Monat <NoBindingIcon /></span><strong>{hm(u.monthHours)} h</strong></> : <span className="muted small">Überstunden</span>}{u.timeBinding === false ? null : <strong className={u.overtime.balanceHours < 0 ? 'neg' : 'pos'}>{signed(u.overtime.balanceHours)} h</strong>}</div>
                <div><span className="muted small">Resturlaub {u.vacation.year}</span><strong>{num(u.vacation.remaining)} Tage</strong></div>
              </div>}
              <div className="team-card-tags">
                {u.sickNotesMissing > 0 && <span className="badge rejected"><ShieldAlert size={12} /> AU ausstehend</span>}
                {u.issueCount > 0 && <span className="badge rejected"><TriangleAlert size={12} /> {u.issueCount} Zeithinweis{u.issueCount === 1 ? '' : 'e'}</span>}
                {bad === 0 && <span className="badge approved">in Ordnung</span>}
              </div>
            </Link>
          );
        })}
        {overview.data && list.length === 0 && <p className="muted">Keine Mitarbeiter.</p>}
      </div>
    </>
  );
}

/* ====================== Archivierte Mitarbeiter ====================== */
export function ArchivePage() {
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const restore = useApiMutation((id: string) => api(`/users/${id}`, { method: 'PATCH', body: { archived: false } }), [['users'], ['overview'], ['team'], ['workdays']]);
  const list = (users.data ?? []).filter((u) => u.archived);
  return (
    <>
      <Link to="/team" className="link emp-back"><ArrowLeft size={15} /> Alle Mitarbeiter</Link>
      <Card title={`Archivierte Mitarbeiter (${list.length})`}>
        <p className="muted" style={{ marginTop: 0 }}>Archivierte können sich nicht anmelden und erscheinen nirgends in der Teamliste, im Kalender oder in Kontrollen. Ihre Daten bleiben erhalten. Nach dem Wiederherstellen sind sie wieder in der Teamliste (zunächst inaktiv, im Reiter Stammdaten wieder aktivieren).</p>
        {list.length === 0 && <p className="muted">Keine archivierten Mitarbeiter.</p>}
        <div style={{ margin: '0 -1.35rem -1.15rem' }}>
          {list.map((u) => (
            <div key={u.id} className="user-row inactive">
              <span className="avatar">{initials(u.name)}</span>
              <div className="who"><Link className="link" to={`/team/${u.id}`}><strong>{u.name}</strong></Link><span>{u.email}</span></div>
              <span className="spacer" />
              <button type="button" className="btn sm" disabled={restore.isPending} onClick={() => restore.mutate(u.id)}><ArchiveRestore size={14} /> Wiederherstellen</button>
            </div>
          ))}
        </div>
        <ErrorMsg error={restore.error} />
      </Card>
    </>
  );
}

/* ====================== Persönliche Seite eines Mitarbeiters ====================== */
type Tab = 'overview' | 'time' | 'absences' | 'overtime' | 'master';
const tabSlugs: Record<Tab, string> = { overview: 'ueberblick', time: 'zeiten', absences: 'abwesenheiten', overtime: 'ueberstunden', master: 'stammdaten' };
const tabLabel: Record<Tab, string> = { overview: 'Überblick', time: 'Zeiten', absences: 'Abwesenheiten', overtime: 'Überstunden', master: 'Stammdaten' };

export function EmployeePage({ me }: { me: Me }) {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const thisYear = new Date().getFullYear();
  // Reiter und Jahr stehen in der Adresse (…/team/<id>?reiter=zeiten&jahr=2025) – Neuladen und Verschicken funktionieren
  const [tabSlug, setTabSlug] = useUrlParam('reiter', 'ueberblick', { replace: false });
  const tab: Tab = (Object.keys(tabSlugs) as Tab[]).find((t) => tabSlugs[t] === tabSlug) ?? 'overview';
  const setTab = (t: Tab) => setTabSlug(tabSlugs[t]);
  const [year, setYear] = useUrlNumber('jahr', thisYear);

  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const states = useQuery({ queryKey: ['states'], queryFn: () => api<{ code: string; name: string }[]>('/states'), staleTime: Infinity });
  const user = users.data?.find((u) => u.id === id);
  const stateName = (c: string | null) => states.data?.find((s) => s.code === c)?.name ?? c ?? '';

  const balance = useQuery({ queryKey: ['balance', year, id], queryFn: () => api<Balance>(`/absences/balance?year=${year}&userId=${id}`), enabled: !!id });
  const overtime = useQuery({ queryKey: ['overtime', id], queryFn: () => api<Overtime>(`/reports/overtime?userId=${id}`), enabled: !!id });
  const issues = useQuery({
    queryKey: ['compliance', 90, id],
    queryFn: () => { const d = new Date(); d.setDate(d.getDate() - 90); return api<{ issues: ComplianceIssue[] }>(`/compliance?from=${localISODate(d)}&to=${localISODate(new Date())}&userId=${id}`); },
    enabled: !!id,
  });
  const sickTodo = useQuery({ queryKey: ['sicknotes'], queryFn: () => api<SickTodo[]>('/absences/sick-notes') });
  const schedules = useQuery({ queryKey: ['schedules', id], queryFn: () => api<Schedule[]>(`/users/${id}/schedules`), enabled: !!id });
  const entitlements = useQuery({ queryKey: ['entitlements', id], queryFn: () => api<Entitlement[]>(`/users/${id}/entitlements`), enabled: !!id });
  const absences = useQuery({ queryKey: ['absences', 'emp', id, year], queryFn: () => api<Absence[]>(`/absences?year=${year}&userId=${id}`), enabled: !!id });

  const del = useApiMutation(() => api(`/users/${id}`, { method: 'DELETE' }), [['users'], ['overview'], ['team'], ['workdays'], ['absences'], ['pending'], ['sicknotes']], () => navigate('/team'));

  const arch = useApiMutation((archived: boolean) => api(`/users/${id}`, { method: 'PATCH', body: { archived } }), [['users'], ['overview'], ['team'], ['workdays'], ['pending'], ['sicknotes']], () => navigate('/team'));

  if (users.data && !user) return <Card><p>Mitarbeiter nicht gefunden. <Link className="link" to="/team">Zurück zur Übersicht</Link></p></Card>;
  if (!user) return null;

  const missing = (sickTodo.data ?? []).filter((t) => t.userId === id).length;
  const issueCount = issues.data?.issues.length ?? 0;
  const sickDays = (absences.data ?? []).filter((a) => a.type === 'sick' && a.status === 'approved').reduce((s, a) => s + a.days, 0);
  const b = balance.data;

  return (
    <>
      <div className="emp-head">
        <Link to="/team" className="link emp-back"><ArrowLeft size={15} /> Alle Mitarbeiter</Link>
        <div className="emp-id">
          <span className="avatar xl">{initials(user.name)}</span>
          <div className="who">
            <h2>{user.name} <span className={`badge ${user.role === 'chef' ? 'brand' : ''}`}>{roleLabel[user.role]}</span>{user.archived ? <span className="badge cancelled">archiviert</span> : !user.active && <span className="badge cancelled">inaktiv</span>}</h2>
            <div className="muted small emp-meta">
              <span>{user.email}</span>
              <span><MapPin size={13} /> {stateName(user.effectiveState)}{user.state ? '' : ' (wie Firma)'}</span>
              <span>seit {dateDE(user.employmentStart)}{user.employmentEnd && <> · <strong className={user.employmentEnd < localISODate(new Date()) ? 'neg' : ''}>{user.employmentEnd < localISODate(new Date()) ? 'Vertrag beendet am' : 'Vertrag endet am'} {dateDE(user.employmentEnd)}</strong></>}</span>
              <span>{user.timeBinding === false ? <NoBindingTag /> : <>{hoursLabel(user)}{isPartTime(user.workdays) ? ` · ${workdaysLabel(user.workdays)}` : ''}</>}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="kpis">
        {user.timeBinding === false ? <><div className="kpi"><div className="muted small">Zeit diesen Monat <NoBindingIcon /></div><div className="big">{hm(overtime.data?.months.find((m) => m.month === localISODate(new Date()).slice(0, 7))?.actualHours ?? 0)} <small className="muted">h</small></div></div><div className="kpi nb-greyed"><div className="muted small">Überstundenkonto</div><div className="big"><GreyedValue /></div></div></> : !hasNoSchedule(user) && <div className="kpi"><div className="muted small">Überstundenkonto</div><div className={`big ${(overtime.data?.balanceHours ?? 0) < 0 ? 'neg' : 'pos'}`}>{overtime.data ? `${signed(overtime.data.balanceHours)} h` : '–'}</div></div>}
        {!hasNoSchedule(user) && <div className="kpi"><div className="muted small">Resturlaub {year}</div><div className="big">{b ? num(b.remaining) : '–'} <small className="muted">von {b ? num(b.entitlement + b.carryover) : '–'}</small></div>{b?.proratedFrom != null && <div><span className="badge pending" title={`Jahresanspruch ${num(b.proratedFrom)} Tage, anteilig bis Vertragsende`}>anteilig bis Vertragsende</span></div>}</div>}
        <div className="kpi"><div className="muted small">Krank {year}</div><div className="big">{num(sickDays)} <small className="muted">Tage</small></div></div>
        <div className="kpi"><div className="muted small">AU ausstehend</div><div className={`big ${missing ? 'neg' : 'pos'}`}>{missing}</div></div>
        <div className="kpi"><div className="muted small">Zeithinweise (90 Tage)</div><div className={`big ${issueCount ? 'neg' : 'pos'}`}>{issueCount}</div></div>
      </div>

      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <div className="tabs" role="tablist">
          {(Object.keys(tabLabel) as Tab[]).map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{tabLabel[t]}</button>)}
        </div>
        {(tab === 'overview' || tab === 'absences') && <YearPicker year={year} setYear={setYear} />}
      </div>

      {tab === 'overview' && (
        <div className="grid2">
          <Card title="Stammdaten & Sollzeit">
            <dl className="facts">
              <dt>E-Mail</dt><dd>{user.email}</dd>
              <dt>Rolle</dt><dd>{roleLabel[user.role]}</dd>
              <dt>Bundesland</dt><dd>{stateName(user.effectiveState)}{user.state ? ' (eigenes)' : ' (wie Firma)'}</dd>
              <dt>Eintritt</dt><dd>{dateDE(user.employmentStart)}</dd>
              <dt>Anfangssaldo</dt><dd>{signed(user.openingOvertimeHours)} h</dd>
              <dt>Aktuelle Sollzeit</dt><dd>{hoursLabel(user)}</dd>
              <dt>Arbeitstage</dt><dd>{workdaysLabel(user.workdays)}{isPartTime(user.workdays) ? ' (Teilzeit)' : ''}</dd>
              {user.vacationWeekdays && <><dt>Urlaub zählt auf</dt><dd>{workdaysLabel(user.vacationWeekdays)}</dd></>}
            </dl>
            {!!schedules.data?.length && (
              <>
                <h3 className="sub">Sollzeit-Verlauf</h3>
                <ul className="list">
                  {[...schedules.data].reverse().map((s) => (
                    <li key={s.validFrom}><span>ab {dateDE(s.validFrom)}</span><span className="spacer" /><span className="muted small">{workdaysLabel(s.workdays)}{s.vacationWeekdays ? ` · Urlaub auf ${workdaysLabel(s.vacationWeekdays)}` : ''}</span><strong>{hoursLabel(s)}</strong></li>
                  ))}
                </ul>
              </>
            )}
          </Card>

          <Card title={`Urlaubskonto ${year}`}>
            {b && (
              <div className="bal">
                <div className="bal-top"><div className="big">{num(b.remaining)} <small>von {num(b.entitlement + b.carryover)} Tagen verbleibend</small></div>{!!b.carryover && <span className="chip">inkl. {num(b.carryover)} Tage Übertrag</span>}</div>
                {b.proratedFrom != null && <p style={{ margin: '0.1rem 0 0.7rem' }}><span className="badge pending">anteilig wegen Vertragsende: {num(b.entitlement)} von {num(b.proratedFrom)} Tagen Jahresanspruch</span></p>}
                <div className="bar" role="img" aria-label="Urlaubsverbrauch">
                  <i className="taken" style={{ width: `${Math.min(100, (b.taken / Math.max(1, b.entitlement + b.carryover)) * 100)}%` }} />
                  <i className="pending" style={{ width: `${Math.min(100, (b.pending / Math.max(1, b.entitlement + b.carryover)) * 100)}%` }} />
                </div>
                <div className="legend-row"><span><i className="dot taken" /> genommen: <strong>{num(b.taken)}</strong></span><span><i className="dot pending" /> beantragt: <strong>{num(b.pending)}</strong></span><span><i className="dot rest" /> verbleibend: <strong>{num(b.remaining)}</strong></span></div>
                {b.entitlement + b.carryover === 0 && <div className="sum-note neg"><TriangleAlert size={16} /><span>Für {year} ist kein Urlaubsanspruch hinterlegt. Unter „Stammdaten bearbeiten“ ergänzen.</span></div>}
              </div>
            )}
            {!!entitlements.data?.length && (
              <>
                <h3 className="sub">Ansprüche je Jahr</h3>
                <ul className="list">
                  {[...entitlements.data].reverse().map((e) => <li key={e.year}><span>{e.year}</span><span className="spacer" /><span className="muted small">{e.carryover ? `+ ${num(e.carryover)} Übertrag · ` : ''}</span>{e.proratedDays != null ? <><strong>{num(e.proratedDays)} Tage</strong><span className="badge pending" title={`Jahresanspruch ${num(e.days)} Tage – im Austrittsjahr anteilig`}>anteilig von {num(e.days)}</span></> : <strong>{num(e.days)} Tage</strong>}</li>)}
                </ul>
              </>
            )}
          </Card>

          <Card title="Auffälligkeiten – Arbeitszeitgesetz (90 Tage)"><ComplianceList days={90} userId={id} moreTo={`/kontrolle/auffaelligkeiten?person=${id}&tage=90`} /></Card>

          <Card title={`Krank ${year}`}>
            <SickList absences={(absences.data ?? []).filter((a) => a.type === 'sick')} />
          </Card>
        </div>
      )}

      {tab === 'time' && <TimeTab userId={id} issues={issues.data?.issues ?? []} />}
      {tab === 'absences' && <AbsencesTab me={me} userId={id} year={year} list={absences.data ?? []} />}
      {tab === 'overtime' && (user.timeBinding === false ? <Card title="Überstundenkonto"><div className="empty"><NoBindingTag /><span>Für {user.name} gibt es kein Überstundenkonto: Arbeitsvertrag ohne Zeitbindung (z. B. Provision). Die Zeiten werden trotzdem erfasst und auf Pausen und Höchstarbeitszeit geprüft.</span></div></Card> : <OvertimeTab data={overtime.data} />)}
      {tab === 'master' && (
        <>
          <UserEditor key={user.id} me={me} user={user} onClose={() => setTab('overview')} />
          {user.id !== me.id && (
            <Card title={user.archived ? 'Archiviert' : 'Archivieren'}>
              <p className="muted" style={{ marginTop: 0 }}>{user.archived ? `${user.name} ist archiviert: nicht anmeldbar und aus Teamliste, Kalender und Kontrollen ausgeblendet. Alle Daten bleiben erhalten.` : `Archivieren blendet ${user.name} aus Teamliste, Kalender und Kontrollen aus und sperrt die Anmeldung. Alle Zeiten und Abwesenheiten bleiben erhalten; unter „Archivierte“ ist die Person jederzeit wieder herstellbar.`}</p>
              <button type="button" className="btn" disabled={arch.isPending} onClick={() => arch.mutate(!user.archived)}>{user.archived ? <><ArchiveRestore size={16} /> Wiederherstellen</> : <><Archive size={16} /> Archivieren</>}</button>
              <ErrorMsg error={arch.error} />
            </Card>
          )}
          {user.id !== me.id && (
            <Card title="Mitarbeiter löschen">
              <p className="muted" style={{ marginTop: 0 }}>Löscht {user.name} endgültig – mit allen Zeiten, Abwesenheiten, Sollzeiten und Urlaubsansprüchen. Das lässt sich nicht rückgängig machen. Wer nur nicht mehr arbeitet, wird besser über „Aktiv“ im Formular oben deaktiviert; dann bleiben die Daten erhalten.</p>
              <button type="button" className="btn danger" onClick={() => setConfirmDelete(true)}><Trash2 size={16} /> Mitarbeiter löschen</button>
            </Card>
          )}
        </>
      )}
      {confirmDelete && (
        <ConfirmDialog title={`${user.name} löschen?`} confirmLabel="Endgültig löschen" pending={del.isPending} error={del.error} onConfirm={() => del.mutate()} onCancel={() => setConfirmDelete(false)}>
          <p><strong>{user.name}</strong> wird mit allen Zeiten, Abwesenheiten, Sollzeiten und Urlaubsansprüchen gelöscht. Das lässt sich nicht rückgängig machen.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

function SickList({ absences }: { absences: Absence[] }) {
  if (!absences.length) return <p className="muted" style={{ margin: 0 }}>Keine Krankmeldungen.</p>;
  return (
    <ul className="list">
      {absences.map((a) => {
        const bd = absenceBadge(a);
        return <li key={a.id}><span>{range(a.startDate, a.endDate)}</span><span className="muted small">{a.days} {a.days === 1 ? 'Tag' : 'Tage'}</span><span className="spacer" /><span className={`badge ${bd.cls}`}>{bd.label}</span></li>;
      })}
    </ul>
  );
}

/* ---- Zeiten (Monat) ---- */
function TimeTab({ userId, issues }: { userId: string; issues: ComplianceIssue[] }) {
  const nowYm = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();
  const [ym, setYm] = useUrlParam('monat', nowYm); // …?reiter=zeiten&monat=2026-09
  const month = /^\d{4}-\d{2}$/.test(ym) ? new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1, 1) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const setMonth = (d: Date) => setYm(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  const from = month.toISOString();
  const to = new Date(month.getFullYear(), month.getMonth() + 1, 1).toISOString();
  const q = useQuery({ queryKey: ['entries', 'emp', userId, from], queryFn: () => api<Entry[]>(`/time/entries?from=${from}&to=${to}&userId=${userId}`) });

  const byDay = new Map<string, Entry[]>();
  for (const e of [...(q.data ?? [])].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const k = localISODate(new Date(e.startedAt));
    byDay.set(k, [...(byDay.get(k) ?? []), e]);
  }
  const days = [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  const total = (q.data ?? []).reduce((s, e) => s + netHours(e), 0);
  const issueOn = (d: string) => issues.filter((i) => i.date === d);

  return (
    <Card
      title={`Zeiten – ${month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}`}
      actions={
        <div className="row">
          <strong>{hm(total)} h</strong>
          <div className="seg">
            <button aria-label="Vorheriger Monat" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft size={16} /></button>
            <button aria-label="Nächster Monat" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight size={16} /></button>
          </div>
        </div>
      }
    >
      <table>
        <thead><tr><th>Tag</th><th>Zeiten</th><th>Mandant · Leistung</th><th className="num">Pause</th><th className="num">Summe</th></tr></thead>
        <tbody>
          {days.map(([d, list]) => {
            let pause = 0;
            list.forEach((e, i) => { const prev = list[i - 1]; if (prev?.endedAt) pause += Math.max(0, (new Date(e.startedAt).getTime() - new Date(prev.endedAt).getTime()) / 60_000); });
            const sum = list.reduce((s, e) => s + netHours(e), 0);
            const projects = [...new Set(list.map((e) => (e.clientName ? `${e.clientName}${e.serviceName ? ` · ${e.serviceName}` : ''}` : '')).filter(Boolean))];
            const bad = issueOn(d);
            return (
              <tr key={d}>
                <td><strong>{dateDE(d)}</strong>{bad.map((i) => <div key={i.code}><span className="badge rejected" title={i.message}>{issueLabel[i.code as IssueCode]}</span></div>)}</td>
                <td>{list.map((e) => `${time(e.startedAt)}–${e.endedAt ? time(e.endedAt) : '…'}`).join(' · ')}</td>
                <td className="muted">{projects.join(', ') || '–'}</td>
                <td className="num">{pause ? `${Math.round(pause)} Min.` : '–'}</td>
                <td className="num"><strong>{hm(sum)} h</strong></td>
              </tr>
            );
          })}
          {q.data && days.length === 0 && <tr><td colSpan={5} className="muted">Keine Zeiten in diesem Monat.</td></tr>}
        </tbody>
      </table>
    </Card>
  );
}

/* ---- Abwesenheiten (Jahr) ---- */
function AbsencesTab({ me, userId, year, list }: { me: Me; userId: string; year: number; list: Absence[] }) {
  const [adding, setAdding] = useState(false);
  const cancel = useApiMutation((id: string) => post(`/absences/${id}/cancel`), [['absences'], ['balance'], ['team'], ['upcoming-approved'], ['overview']]);
  const sorted = [...list].sort((a, b) => b.startDate.localeCompare(a.startDate));
  return (
    <Card title={`Abwesenheiten ${year}`} actions={<button type="button" className="btn sm" onClick={() => setAdding(true)}><CalendarPlus size={14} /> Eintragen</button>}>
      {sorted.length === 0 && <p className="muted" style={{ margin: 0 }}>Keine Abwesenheiten in {year}.</p>}
      <ul className="list">
        {sorted.map((a) => {
          const bd = absenceBadge(a);
          const inactive = a.status === 'cancelled' || a.status === 'rejected';
          return (
            <li key={a.id} style={inactive ? { opacity: 0.55 } : undefined}>
              <strong>{typeLabel[a.type]}{a.halfDay && ' · halber Tag'}</strong>
              <span className="muted">{range(a.startDate, a.endDate)} · {a.days} {a.days === 1 ? 'Tag' : 'Tage'}{a.note ? ` · ${a.note}` : ''}</span>
              <span className="spacer" />
              <span className={`badge ${bd.cls}`}>{bd.label}</span>
              {(a.status === 'pending' || a.status === 'approved') && (
                <button className="link danger" onClick={() => confirm(a.type === 'sick' ? 'Diese Krankmeldung wirklich zurücknehmen?' : 'Diese Abwesenheit wirklich stornieren?') && cancel.mutate(a.id)}>{a.type === 'sick' ? 'Zurücknehmen' : 'Stornieren'}</button>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorMsg error={cancel.error} />
      {adding && <NewAbsenceDialog me={me} initialUser={userId} onClose={() => setAdding(false)} />}
    </Card>
  );
}

/* ---- Überstunden ---- */
function OvertimeTab({ data }: { data?: Overtime }) {
  if (!data) return null;
  const maxSaldo = Math.max(1, ...data.months.map((m) => Math.abs(m.balanceHours)));
  return (
    <Card title="Überstundenkonto">
      <div className="kpis">
        <div className="kpi"><div className="muted small">Kontostand heute</div><div className={`big ${data.balanceHours < 0 ? 'neg' : 'pos'}`}>{signed(data.balanceHours)} h</div></div>
        <div className="kpi"><div className="muted small">Anfangssaldo</div><div className="big">{signed(data.openingHours)} h</div></div>
      </div>
      <table>
        <thead><tr><th>Monat</th><th className="num">Arbeitstage</th><th className="num">Abwesend</th><th className="num">Soll</th><th className="num">Ist</th><th>Saldo</th><th className="num">Konto</th></tr></thead>
        <tbody>
          {[...data.months].reverse().map((o) => (
            <tr key={o.month}>
              <td style={{ textTransform: 'capitalize' }}>{monthDE(o.month)}</td><td className="num">{o.workingDays}</td><td className="num">{o.absenceDays}</td>
              <td className="num">{hrs(o.targetHours)}</td><td className="num">{hrs(o.actualHours)}</td>
              <td className={o.balanceHours < 0 ? 'neg' : 'pos'}><span className={`mini ${o.balanceHours < 0 ? 'neg' : ''}`} style={{ width: `${Math.max(3, (Math.abs(o.balanceHours) / maxSaldo) * 64)}px` }} /> {signed(o.balanceHours)}</td>
              <td className="num"><strong>{signed(o.cumulativeHours)}</strong></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
