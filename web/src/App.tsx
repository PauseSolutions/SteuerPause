import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, CalendarDays, CircleCheckBig, Clock, FolderKanban, KeyRound, LayoutDashboard, LogOut, Monitor, Moon, Palmtree, Settings, Sun, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { api, ApiError, isPriv, roleLabel, type Absence, type Me, type Settings as AppSettings, type SickTodo, type Theme } from './api';
import { Logo } from './Logo';
import { AbsencesPage } from './pages/Absences';
import { AdminPage, type AdminTab } from './pages/Admin';
import { ApprovalsPage } from './pages/Approvals';
import { DashboardPage } from './pages/Dashboard';
import { LoginPage } from './pages/Login';
import { ReportsPage } from './pages/Reports';
import { TimePage } from './pages/Time';
import { Card, ErrorMsg, Field, formData, post, useApiMutation, useToast } from './ui';

const titles: Record<string, [string, string]> = {
  '/start': ['Übersicht', 'Dein Tag auf einen Blick'],
  '/zeit': ['Zeiterfassung', ''],
  '/urlaub': ['Urlaub & Abwesenheit', 'Anträge, Resturlaub und Teamkalender'],
  '/genehmigungen': ['Genehmigungen', 'Offene Anträge und fehlende Krankschreibungen'],
  '/berichte': ['Berichte', 'Stunden und Überstundenkonto'],
  '/einstellungen/mitarbeiter': ['Mitarbeiter', 'Benutzer, Rollen, Sollzeit und Urlaubsanspruch'],
  '/einstellungen/projekte': ['Projekte', 'Optionale Projekte für die Zeiterfassung'],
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
  const sickTodo = useQuery({ queryKey: ['sicknotes'], queryFn: () => api<SickTodo[]>('/absences/sick-notes'), enabled: !!user && isPriv(user) });
  const appSettings = useQuery({ queryKey: ['settings'], queryFn: () => api<AppSettings>('/settings'), enabled: !!user });
  // Gespeicherte Darstellung des Benutzers anwenden (system = Betriebssystem entscheidet)
  useEffect(() => {
    const t = user?.theme ?? 'system';
    if (t === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
  }, [user?.theme]);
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
    { to: '/start', label: 'Übersicht', icon: LayoutDashboard },
    { to: '/zeit', label: 'Zeiterfassung', icon: Clock },
    { to: '/urlaub', label: 'Urlaub', icon: Palmtree },
    ...(isPriv(user) ? [{ to: '/genehmigungen', label: 'Anträge', icon: CircleCheckBig, badge: (pending.data?.length ?? 0) + (sickTodo.data?.length ?? 0) }] : []),
  ];
  const reports: NavItem[] = [{ to: '/berichte', label: 'Berichte', icon: BarChart3 }];
  const settings: NavItem[] = isPriv(user)
    ? [
        { to: '/einstellungen/mitarbeiter', label: 'Mitarbeiter', icon: Users },
        { to: '/einstellungen/projekte', label: 'Projekte', icon: FolderKanban },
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
        <NavLink to="/start" className="brand" aria-label="Zur Übersicht" title="Zur Übersicht"><Logo /></NavLink>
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
        <header className="topbar">
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
          <span className="company">{appSettings.data?.companyName}</span>
          <ThemeSwitch user={user} />
        </header>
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
            <Route path="*" element={<Navigate to="/start" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

const tabs: Record<string, AdminTab> = { mitarbeiter: 'users', projekte: 'projects', feiertage: 'holidays', allgemein: 'settings' };
function SettingsRoute({ me }: { me: Me }) {
  const { tab } = useParams();
  const t = tab ? tabs[tab] : undefined;
  return t ? <AdminPage me={me} tab={t} /> : <Navigate to="/einstellungen/mitarbeiter" replace />;
}

/** Hell/Dunkel/System – wird pro Benutzer in der Datenbank gespeichert (nicht im Cookie) */
function ThemeSwitch({ user }: { user: Me }) {
  const qc = useQueryClient();
  const toast = useToast();
  const set = useApiMutation((theme: Theme) => api('/auth/theme', { method: 'PUT', body: { theme } }), []);
  const options: { value: Theme; label: string; icon: typeof Sun }[] = [
    { value: 'light', label: 'Hell', icon: Sun },
    { value: 'dark', label: 'Dunkel', icon: Moon },
    { value: 'system', label: 'Automatisch (wie das Betriebssystem)', icon: Monitor },
  ];
  const choose = (theme: Theme) => {
    if (theme === user.theme) return;
    const before = user.theme;
    qc.setQueryData<Me>(['me'], { ...user, theme }); // sofort anzeigen
    set.mutate(theme, {
      onError: (e) => { qc.setQueryData<Me>(['me'], { ...user, theme: before }); toast(`Darstellung konnte nicht gespeichert werden: ${(e as Error).message}`, 'error'); },
    });
  };
  return (
    <div className="theme-switch" role="group" aria-label="Darstellung">
      {options.map((o) => (
        <button key={o.value} type="button" title={o.label} aria-label={o.label} aria-pressed={user.theme === o.value} onClick={() => choose(o.value)}><o.icon size={17} /></button>
      ))}
    </div>
  );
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
