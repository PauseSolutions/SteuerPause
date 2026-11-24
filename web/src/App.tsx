import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router';
import { api, ApiError, isPriv, roleLabel, type Me } from './api';
import { AbsencesPage } from './pages/Absences';
import { AdminPage } from './pages/Admin';
import { ApprovalsPage } from './pages/Approvals';
import { LoginPage } from './pages/Login';
import { ReportsPage } from './pages/Reports';
import { TimePage } from './pages/Time';
import { ErrorMsg, Field, Card, formData, post, useApiMutation } from './ui';

export function App() {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<Me>('/auth/me').catch((e) => (e instanceof ApiError && e.status === 401 ? null : Promise.reject(e))),
  });
  if (me.isLoading) return <p className="center">Lädt …</p>;
  if (!me.data) return <LoginPage />;
  const user = me.data;
  const logout = async () => {
    await post('/auth/logout');
    qc.clear();
    await qc.invalidateQueries({ queryKey: ['me'] });
  };
  return (
    <div className="shell">
      <nav className="nav">
        <strong className="brand">Pause Zeit</strong>
        <NavLink to="/zeit">Zeiterfassung</NavLink>
        <NavLink to="/urlaub">Urlaub</NavLink>
        {isPriv(user) && <NavLink to="/genehmigungen">Genehmigungen</NavLink>}
        <NavLink to="/berichte">Berichte</NavLink>
        {user.role === 'admin' && <NavLink to="/admin">Verwaltung</NavLink>}
        <span className="spacer" />
        <NavLink to="/konto" className="who">{user.name} · {roleLabel[user.role]}</NavLink>
        <button className="link" onClick={logout}>Abmelden</button>
      </nav>
      <main className="main">
        <Routes>
          <Route path="/zeit" element={<TimePage me={user} />} />
          <Route path="/urlaub" element={<AbsencesPage me={user} />} />
          {isPriv(user) && <Route path="/genehmigungen" element={<ApprovalsPage />} />}
          <Route path="/berichte" element={<ReportsPage me={user} />} />
          {user.role === 'admin' && <Route path="/admin" element={<AdminPage me={user} />} />}
          <Route path="/konto" element={<AccountPage />} />
          <Route path="*" element={<Navigate to="/zeit" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function AccountPage() {
  const [done, setDone] = useState(false);
  const m = useApiMutation((v: { current: string; next: string }) => post('/auth/password', v), [], () => setDone(true));
  return (
    <Card title="Passwort ändern">
      <form className="form" onSubmit={(e) => { setDone(false); const f = formData(e); m.mutate({ current: f.current!, next: f.next! }); }}>
        <Field label="Aktuelles Passwort"><input name="current" type="password" required autoComplete="current-password" /></Field>
        <Field label="Neues Passwort (min. 10 Zeichen)"><input name="next" type="password" required minLength={10} autoComplete="new-password" /></Field>
        <button className="btn primary">Speichern</button>
        <ErrorMsg error={m.error} />
        {done && <p className="ok">Passwort geändert.</p>}
      </form>
    </Card>
  );
}
