import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, CircleCheckBig, Clock, KeyRound, LayoutDashboard, LogOut, Palmtree, Settings } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router';
import { api, ApiError, isPriv, roleLabel, type Absence, type Me } from './api';
import { AbsencesPage } from './pages/Absences';
import { AdminPage } from './pages/Admin';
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
  '/admin': ['Verwaltung', 'Benutzer, Kunden, Projekte, Leistungen und Einstellungen'],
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
  const nav = [
    { to: '/start', label: 'Übersicht', icon: LayoutDashboard },
    { to: '/zeit', label: 'Zeiten', icon: Clock },
    { to: '/urlaub', label: 'Urlaub', icon: Palmtree },
    ...(isPriv(user) ? [{ to: '/genehmigungen', label: 'Anträge', icon: CircleCheckBig, badge: pending.data?.length }] : []),
    { to: '/berichte', label: 'Berichte', icon: BarChart3 },
    ...(isPriv(user) ? [{ to: '/admin', label: 'Verwaltung', icon: Settings }] : []),
  ];

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="logo"><Clock size={19} /></span>Pause Zeit</div>
        {nav.map((n) => (
          <NavLink key={n.to} to={n.to} className="nav-item">
            <n.icon size={19} />
            <span>{n.label}</span>
            {!!n.badge && <span className="nav-badge">{n.badge}</span>}
          </NavLink>
        ))}
        <div className="user-card">
          <span className="avatar">{initials(user.name)}</span>
          <NavLink to="/konto" className="who" title="Mein Konto">
            <strong>{user.name}</strong>
            <span className="muted small">{roleLabel[user.role]}</span>
          </NavLink>
          <button className="icon-btn" onClick={logout} title="Abmelden" aria-label="Abmelden"><LogOut size={18} /></button>
        </div>
      </aside>
      <div className="content">
        <header className="topbar">
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </header>
        <main className="main">
          <Routes>
            <Route path="/start" element={<DashboardPage me={user} />} />
            <Route path="/zeit" element={<TimePage me={user} />} />
            <Route path="/urlaub" element={<AbsencesPage me={user} />} />
            {isPriv(user) && <Route path="/genehmigungen" element={<ApprovalsPage />} />}
            <Route path="/berichte" element={<ReportsPage me={user} />} />
            {isPriv(user) && <Route path="/admin" element={<AdminPage me={user} />} />}
            <Route path="/konto" element={<AccountPage />} />
            <Route path="*" element={<Navigate to="/start" replace />} />
          </Routes>
        </main>
      </div>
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
