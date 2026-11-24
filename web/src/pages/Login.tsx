import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { ErrorMsg, Field, formData, useApiMutation } from '../ui';

export function LoginPage() {
  const qc = useQueryClient();
  const m = useApiMutation((v: { email: string; password: string }) => api('/auth/login', { body: v }), [['me']]);
  void qc;
  return (
    <div className="login">
      <form className="card form" onSubmit={(e) => { const f = formData(e); m.mutate({ email: f.email!, password: f.password! }); }}>
        <h1>Pause Zeit</h1>
        <Field label="E-Mail"><input name="email" type="email" required autoFocus autoComplete="username" /></Field>
        <Field label="Passwort"><input name="password" type="password" required autoComplete="current-password" /></Field>
        <button className="btn primary" disabled={m.isPending}>Anmelden</button>
        <ErrorMsg error={m.error} />
      </form>
    </div>
  );
}
