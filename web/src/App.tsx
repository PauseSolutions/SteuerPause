import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarOff, CircleCheckBig, Clock, FolderLock, KanbanSquare, KeyRound, Receipt, LayoutDashboard, LogOut, Menu, Monitor, Moon, Settings, ShieldCheck, Sun, UsersRound, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router';
import { api, ApiError, isPriv, roleLabel, type Absence, type Me, type Settings as AppSettings, type SickTodo, type Theme } from './api';
import { Logo } from './Logo';
import { AbsencesPage } from './pages/Absences';
import { ApprovalsPage } from './pages/Approvals';
import { DocumentsPage } from './pages/Documents';
import { DashboardPage } from './pages/Dashboard';
import { LoginPage } from './pages/Login';
import { ForgotPage, ResetPage } from './pages/PasswordReset';
import { MyDays } from './components/MyDays';
import { ControlRoutes } from './pages/Control';
import { DatenschutzPage, ImpressumPage, LegalLinks } from './pages/Legal';
import { ArchivePage, EmployeePage, TeamPage } from './pages/Team';
import { Card, ErrorMsg, Field, formData, post, useApiMutation, useToast } from './ui';

// Seltener genutzte, schwere Seiten werden erst bei Bedarf geladen (kleineres Start-Paket; FullCalendar nur in der Zeiterfassung)
const TimePage = lazy(() => import('./pages/time').then((m) => ({ default: m.TimePage })));
const BoardsRoutes = lazy(() => import('./pages/boards').then((m) => ({ default: m.BoardsRoutes })));
const InvoicesRoutes = lazy(() => import('./pages/invoices').then((m) => ({ default: m.InvoicesRoutes })));
const AdminPage = lazy(() => import('./pages/admin').then((m) => ({ default: m.AdminPage })));

const titles: Record<string, [string, string]> = {
  '/start': ['Übersicht', 'Dein Tag auf einen Blick'],
  '/zeit': ['Zeiterfassung', ''],
  '/abwesenheiten': ['Abwesenheiten', 'Urlaub, Krankmeldung und sonstige Abwesenheit – Konto und Meldungen'],
  '/genehmigungen': ['Anträge', 'Teamleitung: offene Anträge und ausstehende AUs'],
  '/team': ['Team', 'Teamleitung: alle Mitarbeiter auf einen Blick, neue Mitarbeiter anlegen – Klick öffnet die persönliche Seite'],
  '/dokumente': ['Dokumente', 'Festgeschriebene Rechnungen und Mahnungen, nach Mandant geordnet'],
  '/kontrolle': ['Kontrolle', 'Teamleitung: Überstunden, Resturlaub, ausstehende AUs und Zeitverstöße'],
  '/kontrolle/auffaelligkeiten': ['Kontrolle', 'Alle Zeitverstöße nach Arbeitszeitgesetz, nach Monaten gegliedert'],
  '/team/archiv': ['Archivierte Mitarbeiter', 'Teamleitung: nicht mehr aktive Mitarbeiter, jederzeit wiederherstellbar'],
  '/aufgaben': ['Aufgaben', 'Boards mit Spalten und Karten – privat oder für alle'],
  '/einstellungen': ['Einstellungen', ''],
  '/einstellungen/rechte': ['Einstellungen', 'Rollen (Chef / MA) und Zusatzrechte je Benutzer'],
  '/einstellungen/mandanten': ['Einstellungen', 'Mandanten & Leistungen für die Zeiterfassung'],
  '/einstellungen/feiertage': ['Einstellungen', 'Gesetzliche Feiertage je Bundesland und betriebliche freie Tage'],
  '/einstellungen/benachrichtigungen': ['Einstellungen', 'E-Mail-Benachrichtigungen an/aus, Absender und Testversand'],
  '/rechnungen': ['Rechnungen', 'Rechnungen schreiben und Kunden verwalten'],
  '/einstellungen/leistungen': ['Einstellungen', 'Leistungskatalog und Gebührenordnung (StBVV) pflegen'],
  '/einstellungen/vorlagen': ['Einstellungen', 'Standard-Rechnungen mit Texten und Positionen anlegen'],
  '/einstellungen/rechnungen': ['Einstellungen', 'Firmendaten, Nummernkreis, Texte und Design der Rechnungen'],
  '/einstellungen/datev': ['Einstellungen', 'DATEV-Server verbinden: Mandanten mit zuständigem Mitarbeiter, Mitarbeiter-Abgleich'],
  '/einstellungen/aktivitaeten': ['Einstellungen', 'Aktivitätsprotokoll – wer hat wann was geändert'],
  '/einstellungen/danger-zone': ['Einstellungen', 'Bereiche komplett zurücksetzen – Team und Stammdaten bleiben'],
  '/einstellungen/export': ['Einstellungen', 'Personen, Zugänge, Stammdaten und Office 365 zwischen Installationen übertragen'],
  '/einstellungen/api': ['Einstellungen', 'API-Schlüssel für Automatisierungen (z. B. n8n)'],
  '/einstellungen/office365': ['Einstellungen', 'Abwesenheiten in den Office-365-Kalender schreiben'],
  '/einstellungen/allgemein': ['Einstellungen', 'Firma, Sperren und Krankmeldung (AU)'],
  '/konto': ['Mein Konto', 'Standardzeiten und Passwort'],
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
  // Mobil: Menü fährt von rechts herein (Hamburger); schließt bei Navigation, Esc und Klick daneben
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { setMenuOpen(false); }, [loc.pathname]);
  useEffect(() => {
    document.body.classList.toggle('no-scroll', menuOpen);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); document.body.classList.remove('no-scroll'); };
  }, [menuOpen]);
  // Impressum und Datenschutz sind auch ohne Anmeldung erreichbar
  if (loc.pathname === '/impressum') return <ImpressumPage />;
  if (loc.pathname === '/datenschutz') return <DatenschutzPage />;
  if (loc.pathname === '/passwort-vergessen') return <ForgotPage />;
  if (loc.pathname === '/passwort-zuruecksetzen') return <ResetPage />;
  if (me.isLoading) return <p className="center">Lädt …</p>;
  if (!user) return <LoginPage />;

  const logout = async () => {
    await post('/auth/logout').catch(() => {}); // auch bei Fehlern lokal abmelden
    // Alle Daten verwerfen und „nicht angemeldet“ setzen (qc.clear() allein lässt die Oberfläche stehen)
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    qc.setQueryData(['me'], null);
    setMenuOpen(false);
  };
  if (user.mustChangePassword) return <PasswordGate name={user.name} onLogout={logout} />;
  const [title, subtitle] = titles[loc.pathname] ?? (loc.pathname.startsWith('/team/') ? ['Mitarbeiter', 'Alle Informationen auf einer Seite'] : loc.pathname.startsWith('/aufgaben/') ? ['Aufgaben', ''] : loc.pathname.startsWith('/rechnungen') ? ['Rechnungen', 'Rechnungen schreiben und Kunden verwalten'] : ['', '']);
  type NavItem = { to: string; label: string; icon: typeof Clock; badge?: number };
  // Mitarbeiter sehen nur das, was sie selbst betrifft: Übersicht, Zeiterfassung, Abwesenheiten.
  const main: NavItem[] = [
    { to: '/start', label: 'Übersicht', icon: LayoutDashboard },
    { to: '/zeit', label: 'Zeiterfassung', icon: Clock },
    { to: '/abwesenheiten', label: 'Abwesenheiten', icon: CalendarOff },
    ...(user.permissions?.includes('boards') ? [{ to: '/aufgaben', label: 'Aufgaben', icon: KanbanSquare }] : []),
    ...(user.permissions?.some((k) => k === 'invoices' || k === 'invoices_approve' || k === 'invoices_send') ? [{ to: '/rechnungen', label: 'Rechnungen', icon: Receipt }] : []),
  ];
  // Teamleitung (nur Chef): Anträge bearbeiten und Auswertungen
  const teamlead: NavItem[] = isPriv(user)
    ? [
        { to: '/genehmigungen', label: 'Anträge', icon: CircleCheckBig, badge: (pending.data?.length ?? 0) + (sickTodo.data?.length ?? 0) },
        { to: '/team', label: 'Team', icon: UsersRound },
        { to: '/kontrolle', label: 'Kontrolle', icon: ShieldCheck },
        { to: '/dokumente', label: 'Dokumente', icon: FolderLock },
      ]
    : [];
  // Administration: genau ein Einstieg, alles Weitere sind Unterseiten
  const settings: NavItem[] = isPriv(user) ? [{ to: '/einstellungen', label: 'Einstellungen', icon: Settings }] : [];
  const link = (n: NavItem) => (
    <NavLink key={n.to} to={n.to} className="nav-item">
      <n.icon size={19} />
      <span>{n.label}</span>
      {!!n.badge && <span className="nav-badge">{n.badge}</span>}
    </NavLink>
  );
  const fullBleed = loc.pathname === '/zeit' || /^\/aufgaben\/[^/]+/.test(loc.pathname);
  const fillScreen = /^\/aufgaben\/[^/]+/.test(loc.pathname); // Board: nutzt immer die volle Fensterhöhe, nur die Spalten scrollen

  return (
    <div className="shell">
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`} id="main-nav" aria-label="Hauptmenü">
        <div className="side-top">
          <NavLink to="/start" className="brand" aria-label="Zur Übersicht" title="Zur Übersicht"><Logo /></NavLink>
          <button type="button" className="drawer-close" aria-label="Menü schließen" onClick={() => setMenuOpen(false)}><X size={20} /></button>
        </div>
        {main.map(link)}
        {teamlead.length > 0 && <div className="nav-section">Teamleitung</div>}
        {teamlead.map(link)}
        {settings.length > 0 && <div className="nav-section">Administration</div>}
        {settings.map(link)}
        <ThemeSwitch user={user} />
        <div className="user-card">
          <span className="avatar">{initials(user.name)}</span>
          <NavLink to="/konto" className="who" title="Mein Konto">
            <strong>{user.name}</strong>
            <span className="muted small">{roleLabel[user.role]}</span>
          </NavLink>
          <button className="icon-btn" onClick={logout} title="Abmelden" aria-label="Abmelden"><LogOut size={18} /></button>
        </div>
      <LegalLinks className="side-legal" />
        </aside>
      {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
      <div className={`content ${fullBleed ? 'bleed' : ''} ${fillScreen ? 'fill' : ''} ${loc.pathname === '/zeit' ? 'fill-time' : ''}`}>
        <header className="topbar">
          <NavLink to="/start" className="top-mark" aria-label="Zur Übersicht" title="Zur Übersicht"><Logo variant="mark" /></NavLink>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
          <span className="company">{appSettings.data?.companyName}</span>
          <button type="button" className="menu-btn" aria-label="Menü öffnen" aria-expanded={menuOpen} aria-controls="main-nav" onClick={() => setMenuOpen(true)}><Menu size={22} /></button>
        </header>
        <main className="main">
          <Suspense fallback={<p className="center">Lädt …</p>}>
          <Routes>
            <Route path="/start" element={<DashboardPage me={user} />} />
            <Route path="/zeit" element={<TimePage me={user} />} />
            <Route path="/abwesenheiten" element={<AbsencesPage me={user} />} />
            <Route path="/aufgaben/*" element={<BoardsRoutes me={user} />} />
            <Route path="/rechnungen/*" element={<InvoicesRoutes me={user} />} />
            <Route path="/urlaub" element={<Navigate to="/abwesenheiten" replace />} />
            {isPriv(user) && <Route path="/genehmigungen" element={<ApprovalsPage />} />}
            {isPriv(user) && <Route path="/team" element={<TeamPage me={user} />} />}
            <Route path="/team/verwaltung" element={<Navigate to="/team" replace />} />
            {isPriv(user) && <Route path="/team/archiv" element={<ArchivePage />} />}
            {isPriv(user) && <Route path="/team/:id" element={<EmployeePage me={user} />} />}
            {isPriv(user) && <Route path="/dokumente" element={<DocumentsPage />} />}
            {isPriv(user) && <Route path="/kontrolle/*" element={<ControlRoutes />} />}
            {isPriv(user) && <Route path="/einstellungen/*" element={<AdminPage />} />}
            <Route path="/einstellungen/mitarbeiter" element={<Navigate to="/team" replace />} />
            <Route path="/admin" element={<Navigate to="/einstellungen" replace />} />
            <Route path="/konto" element={<AccountPage me={user} />} />
            <Route path="*" element={<Navigate to="/start" replace />} />
          </Routes>
          </Suspense>
        </main>
      </div>
    </div>
  );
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

function AccountPage({ me }: { me: Me }) {
  const [done, setDone] = useState(false);
  const qc = useQueryClient();
  const m = useApiMutation((v: { current: string; next: string }) => post('/auth/password', v), [], () => { setDone(true); void qc.invalidateQueries({ queryKey: ['me'] }); });
  return (
    <>
    <MyDays key={JSON.stringify(me.dayTemplates ?? null)} me={me} />
    <Card title="Passwort ändern">
      <form className="form" style={{ maxWidth: 420 }} onSubmit={(e) => { setDone(false); const f = formData(e); m.mutate({ current: f.current!, next: f.next! }); }}>
        <Field label="Aktuelles Passwort"><input name="current" type="password" required autoComplete="current-password" /></Field>
        <Field label="Neues Passwort (min. 10 Zeichen)"><input name="next" type="password" required minLength={10} autoComplete="new-password" /></Field>
        <button className="btn primary"><KeyRound size={16} /> Speichern</button>
        <ErrorMsg error={m.error} />
        {done && <p className="ok">Passwort geändert.</p>}
      </form>
    </Card>
    </>
  );
}

/**
 * Hat die Administration das Passwort gesetzt, geht es erst weiter, wenn die Person ein eigenes festlegt:
 * Statt der Oberfläche (und ohne Stammdaten) erscheint nur dieses Fenster.
 */
function PasswordGate({ name, onLogout }: { name: string; onLogout: () => void }) {
  const qc = useQueryClient();
  const ref = useRef<HTMLDialogElement>(null);
  const [mismatch, setMismatch] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const m = useApiMutation((v: { current: string; next: string }) => post('/auth/password', v), [], () => { void qc.invalidateQueries({ queryKey: ['me'] }); });
  return (
    <div className="login">
      <dialog ref={ref} className="modal" onCancel={(e) => e.preventDefault()} aria-labelledby="pw-gate-title">
        <h2 id="pw-gate-title"><KeyRound size={20} /> Eigenes Passwort festlegen</h2>
        <p className="notice" role="alert">Achtung: Dein Passwort wurde von der Administration vergeben. Hallo {name}, bitte lege jetzt ein eigenes Passwort fest – erst danach geht es weiter.</p>
        <form className="form" onSubmit={(e) => {
          e.preventDefault(); const f = formData(e);
          if (f.next !== f.repeat) return setMismatch(true);
          setMismatch(false); m.mutate({ current: f.current!, next: f.next! });
        }}>
          <Field label="Das vergebene Passwort (aktuell)"><input name="current" type="password" required autoFocus autoComplete="current-password" /></Field>
          <Field label="Neues Passwort (mindestens 10 Zeichen)"><input name="next" type="password" required minLength={10} autoComplete="new-password" /></Field>
          <Field label="Neues Passwort wiederholen"><input name="repeat" type="password" required minLength={10} autoComplete="new-password" /></Field>
          {mismatch && <p className="error">Die beiden neuen Passwörter sind nicht gleich.</p>}
          <ErrorMsg error={m.error} />
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <button type="button" className="btn" onClick={onLogout}>Abmelden</button>
            <button className="btn primary" disabled={m.isPending}>Passwort speichern</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
