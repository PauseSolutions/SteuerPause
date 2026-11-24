import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Info, Lock, Send } from 'lucide-react';
import { useState } from 'react';
import { api, dateTimeDE } from '../../api';
import { Card, Field, SaveBar, useApiMutation } from '../../ui';

/* ====================== Benachrichtigungen (E-Mail über Office 365) ====================== */
interface NotifStatus { notifyNewRequest: boolean; notifyDecision: boolean; notifyPasswordReset: true; mailSender: string; appUrl: string; ready: boolean; lastError: string | null; lastSentAt: string | null }
type Msg = { kind: 'ok' | 'err'; text: string } | null;

export function NotificationsTab() {
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api<NotifStatus>('/integrations/notifications') });
  if (!q.data) return null;
  return <NotificationsForm key={JSON.stringify(q.data)} st={q.data} />;
}

function NotificationsForm({ st }: { st: NotifStatus }) {
  const init = { notifyNewRequest: st.notifyNewRequest, notifyDecision: st.notifyDecision, mailSender: st.mailSender, appUrl: st.appUrl };
  const [d, setD] = useState(init);
  const [msg, setMsg] = useState<Msg>(null);
  const dirty = JSON.stringify(d) !== JSON.stringify(init);
  const upd = (patch: Partial<typeof init>) => setD((x) => ({ ...x, ...patch }));
  const save = useApiMutation((b: object) => api('/integrations/notifications', { method: 'PUT', body: b }), [['notifications']], () => setMsg(null));
  const test = useApiMutation(() => api<{ ok: boolean; message: string }>('/integrations/notifications/test', { method: 'POST', body: {} }), [['notifications']]);
  const runTest = () => test.mutate(undefined, { onSuccess: (r) => setMsg({ kind: r.ok ? 'ok' : 'err', text: r.message }), onError: (e) => setMsg({ kind: 'err', text: (e as Error).message }) });
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  return (
    <>
      <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(d); }}>
        <Card title="E-Mail-Benachrichtigungen">
          <div className="settings-block">
            <label className="switch">
              <input type="checkbox" checked={d.notifyNewRequest} onChange={(e) => upd({ notifyNewRequest: e.target.checked })} />
              <span>Neuer Antrag geht an die Teamleitung<small>Alle aktiven Chefs bekommen eine E-Mail, sobald ein Mitarbeiter Urlaub oder eine sonstige Abwesenheit beantragt.</small></span>
            </label>
            <label className="switch">
              <input type="checkbox" checked={d.notifyDecision} onChange={(e) => upd({ notifyDecision: e.target.checked })} />
              <span>Antrag genehmigt oder abgelehnt geht an den Mitarbeiter<small>Mit Begründung, falls die Teamleitung eine angegeben hat.</small></span>
            </label>
            <label className="switch">
              <input type="checkbox" checked disabled readOnly />
              <span>Passwort vergessen <Lock size={13} style={{ verticalAlign: -1 }} /><small>Link zum Zurücksetzen des Passworts, eine Stunde gültig. Ist immer eingeschaltet und kann nicht abgewählt werden.</small></span>
            </label>
          </div>
        </Card>

        <Card title="Absender und Adresse">
          <div className="form two">
            <Field label="Absender-Postfach (E-Mail)"><input type="email" value={d.mailSender} onChange={(e) => upd({ mailSender: e.target.value })} placeholder="hr-portal@steuer-pause.de" autoComplete="off" /></Field>
            <Field label="Adresse der App (für Links in E-Mails)"><input type="url" value={d.appUrl} onChange={(e) => upd({ appUrl: e.target.value })} placeholder={origin || 'https://beta.steuer-pause.de'} autoComplete="off" spellCheck={false} /></Field>
          </div>
          <p className="muted small" style={{ display: 'flex', gap: '0.5rem', marginBottom: 0 }}><Info size={16} style={{ flex: 'none', marginTop: 2 }} /><span>Die E-Mails laufen über dieselbe Microsoft-365-App wie der Kalender (Zugangsdaten im Reiter <strong>Office 365</strong>). Ohne eingetragene <strong>Adresse der App</strong> kann in Produktion kein Link verschickt werden – dann funktioniert auch „Passwort vergessen“ nicht.{origin && !d.appUrl && <> Du bist gerade auf <code>{origin}</code>.</>}</span></p>
        </Card>
        <SaveBar dirty={dirty} pending={save.isPending} error={save.error} onReset={() => setD(init)} />
      </form>

      <Card title="Status & Test">
        <div className="row wrap" style={{ marginBottom: '0.8rem' }}>
          <span className={`badge ${st.ready ? 'approved' : 'rejected'}`}>{st.ready ? 'Versand eingerichtet' : 'Nicht eingerichtet'}</span>
          <span className="muted">{st.lastSentAt ? `Letzte erfolgreiche E-Mail: ${dateTimeDE(st.lastSentAt)}` : 'Noch keine E-Mail gesendet'}</span>
        </div>
        {!st.ready && <p className="muted small">Zum Versenden fehlen noch die Office-365-Zugangsdaten (Reiter Office 365) und/oder das Absender-Postfach.</p>}
        {st.lastError && <p className="error" style={{ display: 'flex', gap: '0.5rem' }}><CircleAlert size={17} style={{ flex: 'none', marginTop: 2 }} /> Letzter Fehler: {st.lastError}</p>}
        <div className="row wrap">
          <button type="button" className="btn" disabled={test.isPending || dirty || !st.ready} onClick={runTest}><Send size={16} /> Testnachricht an mich senden</button>
          {dirty && <span className="muted small">Bitte zuerst speichern.</span>}
        </div>
        {msg && <p className={msg.kind === 'ok' ? 'ok' : 'error'} style={{ display: 'flex', gap: '0.5rem', marginBottom: 0 }}>{msg.kind === 'ok' ? <CircleCheck size={17} style={{ flex: 'none', marginTop: 2 }} /> : <CircleAlert size={17} style={{ flex: 'none', marginTop: 2 }} />} {msg.text}</p>}
      </Card>

      <Card title="Einrichtung in Microsoft 365 (einmalig)">
        <ol className="steps">
          <li><strong>Berechtigung ergänzen:</strong> In Entra ID bei derselben App-Registrierung wie für den Kalender: API-Berechtigungen → Microsoft Graph → <strong>Anwendungsberechtigungen</strong> → <code>Mail.Send</code> → „Administratorzustimmung erteilen“.</li>
          <li><strong>Absender-Postfach:</strong> z. B. ein Shared Mailbox <code>hr-portal@steuer-pause.de</code> anlegen und oben eintragen. Antworten landen dort.</li>
          <li><strong>Auf das Absender-Postfach beschränken (wichtig):</strong> Ohne Beschränkung dürfte die App im Namen <em>aller</em> Postfächer senden. In Exchange Online PowerShell:
            <pre className="code" tabIndex={0}>{`New-DistributionGroup -Name "SteuerPause-HR-Mail" -Type Security -Members hr-portal@steuer-pause.de
New-ApplicationAccessPolicy -AppId <Anwendungs-ID> -PolicyScopeGroupId SteuerPause-HR-Mail@steuer-pause.de -AccessRight RestrictAccess -Description "HR Portal: nur Absender-Postfach"
Test-ApplicationAccessPolicy -Identity hr-portal@steuer-pause.de -AppId <Anwendungs-ID>`}</pre>
            Wird dieselbe Richtlinie auch für den Kalender genutzt, das Absender-Postfach einfach in dieselbe Gruppe aufnehmen. Die Richtlinie wirkt ggf. erst nach einigen Minuten.</li>
          <li><strong>Prüfen:</strong> Absender und App-Adresse eintragen, speichern, dann „Testnachricht an mich senden“.</li>
        </ol>
      </Card>
    </>
  );
}
