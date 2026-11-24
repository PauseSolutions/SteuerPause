import { CalendarCheck, Palmtree, TrendingUp } from 'lucide-react';
import { Link } from 'react-router';
import { api } from '../api';
import { Logo } from '../Logo';
import { LegalLinks } from './Legal';
import { ErrorMsg, Field, formData, useApiMutation } from '../ui';

export function LoginPage() {
  const m = useApiMutation((v: { email: string; password: string }) => api('/auth/login', { body: v }), [['me']]);
  return (
    <div className="login">
      <aside className="login-hero">
        <Logo variant="mark" className="watermark" />
        <Logo className="lockup" />
        <h2>Zeiten erfassen. Urlaub planen. Fertig.</h2>
        <p>Zeiterfassung und Urlaubsverwaltung für die Steuer-Pause – schlank und übersichtlich.</p>
        <ul>
          <li><CalendarCheck size={18} /> Kalender mit Drag &amp; Drop</li>
          <li><Palmtree size={18} /> Urlaub &amp; Feiertage je Bundesland</li>
          <li><TrendingUp size={18} /> Überstundenkonto &amp; Auswertungen</li>
        </ul>
      </aside>
      <main className="login-form">
        <form className="form" onSubmit={(e) => { const f = formData(e); m.mutate({ email: f.email!, password: f.password! }); }}>
          <Logo className="mobile-logo" />
          <div>
            <h1>Willkommen zurück</h1>
            <p className="muted" style={{ margin: '0.3rem 0 0' }}>Melde dich an, um deine Zeiten zu erfassen.</p>
          </div>
          <Field label="E-Mail"><input name="email" type="email" required autoFocus autoComplete="username" /></Field>
          <Field label="Passwort"><input name="password" type="password" required autoComplete="current-password" /></Field>
          <button className="btn primary lg" disabled={m.isPending}>Anmelden</button>
          <Link className="link" to="/passwort-vergessen" style={{ textAlign: 'center' }}>Passwort vergessen?</Link>
          <ErrorMsg error={m.error} />
        </form>
        <LegalLinks className="login-legal" />
      </main>
    </div>
  );
}
