import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, CalendarDays, CircleCheckBig, Clock, FolderKanban, KeyRound, LayoutDashboard, LogOut, Palmtree, Settings, Tags, Users } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { api, ApiError, isPriv, roleLabel, type Absence, type Me } from './api';
import { AbsencesPage } from './pages/Absences';
import { AdminPage, type AdminTab } from './pages/Admin';
import { ApprovalsPage } from './pages/Approvals';
import { DashboardPage } from './pages/Dashboard';
import { LoginPage } from './pages/Login';
import { ReportsPage } from './pages/Reports';
import { TimePage } from './pages/Time';
import { Card, ErrorMsg, Field, formData, post, useApiMutation } from './ui';

const titles: Record<string, [string, string]> = {
  '/start': ['Übersicht', 'Dein Tag auf einen Blick'],
  '/zeit': ['Zeiterfassung', 'Ziehen zum Erfassen · Ziehen zum Verschieben · Rand ziehen zum Verlängern'],
  '/urlaub': ['Urlaub & Abwesenheit', 'Anträge, Resturlaub und Teamkalender'],
  '/genehmigungen': ['Genehmigungen', 'Offene Anträge deines Teams'],
  '/berichte': ['Berichte', 'Auswertungen und Überstundenkonto'],
  '/einstellungen/mitarbeiter': ['Mitarbeiter', 'Benutzer, Rollen, Sollzeit und Urlaubsanspruch'],
  '/einstellungen/projekte': ['Kunden & Projekte', 'Kunden, Projekte und Stundensätze'],
  '/einstellungen/leistungen': ['Leistungen', 'Tätigkeitsarten für Zeiteinträge pflegen'],
  '/einstellungen/feiertage': ['Feiertage', 'Gesetzliche Feiertage je Bundesland und betriebliche freie Tage'],
  '/einstellungen/allgemein': ['Allgemein & Sperren', 'Zeiträume sperren und Zeiterfassung konfigurieren'],
  '/konto': ['Mein Konto', 'Passwort ändern'],
};

const initials = (n: string) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

export function App() {
  const qc = useQueryClient();
  const loc = useLocation();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<Me>('/auth/me').catch((e) => (e instanceof ApiError && e.status === 401 ? null : Promise.reject(e))),
  });
  const user = me.data;
  const pending = useQuery({
    queryKey: ['pending'],
    queryFn: () => api<Absence[]>('/absences?all=true&status=pending'),
    enabled: !!user && isPriv(user),
  });
  if (me.isLoading) return <p className="center">Lädt …</p>;
  if (!user) return <LoginPage />;

  const logout = async () => {
    await post('/auth/logout');
    qc.clear();
    await qc.invalidateQueries({ queryKey: ['me'] });
  };
  const [title, subtitle] = titles[loc.pathname] ?? ['', ''];
  type NavItem = { to: string; label: string; icon: typeof Clock; badge?: number };
  const main: NavItem[] = [
    { to: '/zeit', label: 'Zeiterfassung', icon: Clock },
    { to: '/start', label: 'Übersicht', icon: LayoutDashboard },
    { to: '/urlaub', label: 'Urlaub', icon: Palmtree },
    ...(isPriv(user) ? [{ to: '/genehmigungen', label: 'Anträge', icon: CircleCheckBig, badge: pending.data?.length }] : []),
  ];
  const reports: NavItem[] = [{ to: '/berichte', label: 'Berichte', icon: BarChart3 }];
  const settings: NavItem[] = isPriv(user)
    ? [
        { to: '/einstellungen/mitarbeiter', label: 'Mitarbeiter', icon: Users },
        { to: '/einstellungen/projekte', label: 'Kunden & Projekte', icon: FolderKanban },
        { to: '/einstellungen/leistungen', label: 'Leistungen', icon: Tags },
        { to: '/einstellungen/feiertage', label: 'Feiertage', icon: CalendarDays },
        { to: '/einstellungen/allgemein', label: 'Allgemein & Sperren', icon: Settings },
      ]
    : [];
  const link = (n: NavItem) => (
    <NavLink key={n.to} to={n.to} className="nav-item">
      <n.icon size={19} />
      <span>{n.label}</span>
      {!!n.badge && <span className="nav-badge">{n.badge}</span>}
    </NavLink>
  );
  const fullBleed = loc.pathname === '/zeit';

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="logo"><Clock size={19} /></span>Pause Zeit</div>
        {main.map(link)}
        <div className="nav-section">Auswertung</div>
        {reports.map(link)}
        {settings.length > 0 && <div className="nav-section">Einstellungen</div>}
        {settings.map(link)}
        <div className="user-card">
          <span className="avatar">{initials(user.name)}</span>
          <NavLink to="/konto" className="who" title="Mein Konto">
            <strong>{user.name}</strong>
            <span className="muted small">{roleLabel[user.role]}</span>
          </NavLink>
          <button className="icon-btn" onClick={logout} title="Abmelden" aria-label="Abmelden"><LogOut size={18} /></button>
        </div>
      </aside>
      <div className={`content ${fullBleed ? 'bleed' : ''}`}>
        {!fullBleed && (
          <header className="topbar">
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </header>
        )}
        <main className="main">
          <Routes>
            <Route path="/start" element={<DashboardPage me={user} />} />
            <Route path="/zeit" element={<TimePage me={user} />} />
            <Route path="/urlaub" element={<AbsencesPage me={user} />} />
            {isPriv(user) && <Route path="/genehmigungen" element={<ApprovalsPage />} />}
            <Route path="/berichte" element={<ReportsPage me={user} />} />
            {isPriv(user) && <Route path="/einstellungen" element={<Navigate to="/einstellungen/mitarbeiter" replace />} />}
            {isPriv(user) && <Route path="/einstellungen/:tab" element={<SettingsRoute me={user} />} />}
            <Route path="/admin" element={<Navigate to="/einstellungen/mitarbeiter" replace />} />
            <Route path="/konto" element={<AccountPage />} />
            <Route path="*" element={<Navigate to="/zeit" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

const tabs: Record<string, AdminTab> = { mitarbeiter: 'users', projekte: 'projects', leistungen: 'services', feiertage: 'holidays', allgemein: 'settings' };
function SettingsRoute({ me }: { me: Me }) {
  const { tab } = useParams();
  const t = tab ? tabs[tab] : undefined;
  return t ? <AdminPage me={me} tab={t} /> : <Navigate to="/einstellungen/mitarbeiter" replace />;
}

function AccountPage() {
  const [done, setDone] = useState(false);
  const m = useApiMutation((v: { current: string; next: string }) => post('/auth/password', v), [], () => setDone(true));
  return (
    <Card title="Passwort ändern">
      <form className="form" style={{ maxWidth: 420 }} onSubmit={(e) => { setDone(false); const f = formData(e); m.mutate({ current: f.current!, next: f.next! }); }}>
        <Field label="Aktuelles Passwort"><input name="current" type="password" required autoComplete="current-password" /></Field>
        <Field label="Neues Passwort (min. 10 Zeichen)"><input name="next" type="password" required minLength={10} autoComplete="new-password" /></Field>
        <button className="btn primary"><KeyRound size={16} /> Speichern</button>
        <ErrorMsg error={m.error} />
        {done && <p className="ok">Passwort geändert.</p>}
      </form>
    </Card>
  );
}
