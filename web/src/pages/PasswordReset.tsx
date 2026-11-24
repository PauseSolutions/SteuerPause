import { CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api';
import { Logo } from '../Logo';
import { ErrorMsg, Field, formData, useApiMutation } from '../ui';
import { LegalLinks } from './Legal';

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="login">
      <aside className="login-hero">
        <Logo variant="mark" className="watermark" />
        <Logo className="lockup" />
        <h2>Steuer-Pause: HR Portal</h2>
      </aside>
      <main className="login-form">
        <div className="form">
          <Logo className="mobile-logo" />
          <h1>{title}</h1>
          {children}
        </div>
        <LegalLinks className="login-legal" />
      </main>
    </div>
  );
}

/** „Passwort vergessen?“: E-Mail-Adresse eingeben, Link per E-Mail erhalten */
export function ForgotPage() {
  const m = useApiMutation((email: string) => api<{ message: string }>('/auth/forgot', { body: { email } }), []);
  return (
    <Shell title="Passwort vergessen?">
      {m.isSuccess ? (
        <>
          <p className="ok" style={{ display: 'flex', gap: '0.5rem' }}><CircleCheck size={18} style={{ flex: 'none', marginTop: 2 }} /> {m.data.message}</p>
          <p className="muted small">Der Link ist eine Stunde gültig. Schau auch im Spam-Ordner nach.</p>
        </>
      ) : (
        <form className="form" onSubmit={(e) => { const f = formData(e); m.mutate(f.email!); }}>
          <p className="muted" style={{ margin: 0 }}>Gib deine E-Mail-Adresse ein. Wir schicken dir einen Link, mit dem du ein neues Passwort festlegen kannst.</p>
          <Field label="E-Mail"><input name="email" type="email" required autoFocus autoComplete="username" /></Field>
          <button className="btn primary lg" disabled={m.isPending}>Link anfordern</button>
          <ErrorMsg error={m.error} />
        </form>
      )}
      <Link className="link" to="/">Zurück zur Anmeldung</Link>
    </Shell>
  );
}

/** Link aus der E-Mail: neues Passwort festlegen */
export function ResetPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [mismatch, setMismatch] = useState(false);
  const m = useApiMutation((password: string) => api('/auth/reset', { body: { token, password } }), []);
  return (
    <Shell title="Neues Passwort festlegen">
      {m.isSuccess ? (
        <>
          <p className="ok" style={{ display: 'flex', gap: '0.5rem' }}><CircleCheck size={18} style={{ flex: 'none', marginTop: 2 }} /> Dein Passwort wurde geändert. Alle bisherigen Anmeldungen wurden beendet.</p>
          <Link className="btn primary lg" to="/">Jetzt anmelden</Link>
        </>
      ) : (
        <form className="form" onSubmit={(e) => { const f = formData(e); if (f.password !== f.again) return setMismatch(true); setMismatch(false); m.mutate(f.password!); }}>
          <Field label="Neues Passwort (min. 10 Zeichen)"><input name="password" type="password" required minLength={10} autoFocus autoComplete="new-password" /></Field>
          <Field label="Passwort wiederholen"><input name="again" type="password" required minLength={10} autoComplete="new-password" /></Field>
          <button className="btn primary lg" disabled={m.isPending || !token}>Passwort speichern</button>
          {mismatch && <p className="error">Die beiden Passwörter sind nicht gleich.</p>}
          {!token && <p className="error">Dieser Link ist unvollständig. Bitte den Link aus der E-Mail verwenden.</p>}
          <ErrorMsg error={m.error} />
          <Link className="link" to="/passwort-vergessen">Neuen Link anfordern</Link>
        </form>
      )}
    </Shell>
  );
}
