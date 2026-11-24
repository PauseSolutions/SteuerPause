import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Info, RefreshCw, Plug } from 'lucide-react';
import { useState } from 'react';
import { api, dateTimeDE } from '../../api';
import { Card, Field, SaveBar, useApiMutation } from '../../ui';

/* ====================== Office 365 ====================== */
interface M365Status { enabled: boolean; tenantId: string; clientId: string; hasSecret: boolean; mailbox: string; lastSyncAt: string | null; lastError: string | null; eventCount: number }
type Msg = { kind: 'ok' | 'err'; text: string } | null;

export function M365Tab() {
  const q = useQuery({ queryKey: ['m365'], queryFn: () => api<M365Status>('/integrations/m365') });
  const [msg, setMsg] = useState<Msg>(null);
  if (!q.data) return null;
  return <M365Form key={JSON.stringify(q.data)} st={q.data} msg={msg} setMsg={setMsg} />;
}

function M365Form({ st, msg, setMsg }: { st: M365Status; msg: Msg; setMsg: (m: Msg) => void }) {
  const init = { enabled: st.enabled, tenantId: st.tenantId, clientId: st.clientId, secret: '', mailbox: st.mailbox };
  const [d, setD] = useState(init);
  const dirty = JSON.stringify(d) !== JSON.stringify(init);
  const upd = (patch: Partial<typeof init>) => setD((x) => ({ ...x, ...patch }));

  const save = useApiMutation(
    (b: object) => api('/integrations/m365', { method: 'PUT', body: b }),
    [['m365']],
    () => { setMsg({ kind: 'ok', text: 'Gespeichert.' }); setD((x) => ({ ...x, secret: '' })); }, // Secret-Feld nach dem Speichern leeren (es wird nie wieder angezeigt)
  );
  const test = useApiMutation(() => api<{ ok: boolean; message?: string; calendarName?: string }>('/integrations/m365/test', { method: 'POST', body: {} }), [], undefined);
  const sync = useApiMutation(() => api<{ created: number; updated: number; deleted: number; unchanged: number; failed: number; error: string | null }>('/integrations/m365/sync', { method: 'POST', body: {} }), [['m365']]);
  const busy = test.isPending || sync.isPending;

  const runTest = () => {
    setMsg(null);
    test.mutate(undefined, {
      onSuccess: (r) => setMsg(r.ok ? { kind: 'ok', text: `Verbindung steht. Kalender: „${r.calendarName}“.` } : { kind: 'err', text: r.message ?? 'Verbindung fehlgeschlagen.' }),
      onError: (e) => setMsg({ kind: 'err', text: (e as Error).message }),
    });
  };
  const runSync = () => {
    setMsg(null);
    sync.mutate(undefined, {
      onSuccess: (r) => setMsg({ kind: r.failed ? 'err' : 'ok', text: `Abgleich fertig: ${r.created} neu, ${r.updated} geändert, ${r.deleted} entfernt, ${r.unchanged} unverändert${r.failed ? `, ${r.failed} fehlgeschlagen (${r.error})` : ''}.` }),
      onError: (e) => setMsg({ kind: 'err', text: (e as Error).message }),
    });
  };

  return (
    <>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          setMsg(null);
          save.mutate({ enabled: d.enabled, tenantId: d.tenantId, clientId: d.clientId, mailbox: d.mailbox, ...(d.secret ? { clientSecret: d.secret } : {}) });
        }}
      >
        <Card title="Office-365-Kalender">
          <div className="settings-block">
            <label className="switch">
              <input type="checkbox" checked={d.enabled} onChange={(e) => upd({ enabled: e.target.checked })} />
              <span>Abwesenheiten automatisch in einen Office-365-Kalender schreiben<small>Als ganztägige Termine mit Status „Abwesend“, z. B. in einen Shared-Kalender. Änderungen und Stornos werden nachgeführt.</small></span>
            </label>
            <p className="muted small" style={{ display: 'flex', gap: '0.5rem' }}><Info size={16} style={{ flex: 'none', marginTop: 2 }} /><span>Im Kalender stehen <strong>genehmigte</strong> Abwesenheiten (Krankmeldungen sofort, ohne Genehmigung). <strong>Urlaub</strong> heißt „Name – Urlaub“, <strong>Krank und Sonstiges</strong> heißen neutral „Name – abwesend“. Notizen und Begründungen werden nie übertragen.</span></p>
          </div>
          <div className="form two">
            <Field label="Verzeichnis-ID (Tenant)"><input value={d.tenantId} onChange={(e) => upd({ tenantId: e.target.value })} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" spellCheck={false} /></Field>
            <Field label="Anwendungs-ID (Client)"><input value={d.clientId} onChange={(e) => upd({ clientId: e.target.value })} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" spellCheck={false} /></Field>
            <Field label="Client-Secret (Wert)">
              <input type="password" value={d.secret} onChange={(e) => upd({ secret: e.target.value })} placeholder={st.hasSecret ? '•••••••• gespeichert – leer lassen zum Beibehalten' : 'Geheimer Clientschlüssel'} autoComplete="new-password" />
            </Field>
            <Field label="Postfach des Kalenders (E-Mail)"><input type="email" value={d.mailbox} onChange={(e) => upd({ mailbox: e.target.value })} placeholder="abwesenheit@firma.de" autoComplete="off" /></Field>
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>Das Client-Secret wird verschlüsselt gespeichert und nie wieder angezeigt.</p>
        </Card>
        <SaveBar dirty={dirty} pending={save.isPending} error={save.error} onReset={() => setD(init)} />
      </form>

      <Card title="Status & Aktionen">
        <div className="row wrap" style={{ marginBottom: '0.8rem' }}>
          <span className={`badge ${st.enabled ? 'approved' : ''}`}>{st.enabled ? 'Aktiv' : 'Nicht aktiv'}</span>
          <span className="muted">{st.lastSyncAt ? `Letzter erfolgreicher Abgleich: ${dateTimeDE(st.lastSyncAt)}` : 'Noch kein Abgleich'} · {st.eventCount} {st.eventCount === 1 ? 'Termin' : 'Termine'} im Kalender</span>
        </div>
        {st.lastError && <p className="error" style={{ display: 'flex', gap: '0.5rem' }}><CircleAlert size={17} style={{ flex: 'none', marginTop: 2 }} /> Letzter Fehler: {st.lastError}</p>}
        <div className="row wrap">
          <button type="button" className="btn" disabled={busy || dirty || !st.hasSecret} onClick={runTest}><Plug size={16} /> Verbindung testen</button>
          <button type="button" className="btn" disabled={busy || dirty || !st.enabled} onClick={runSync}><RefreshCw size={16} /> Jetzt abgleichen</button>
          {dirty && <span className="muted small">Bitte zuerst speichern.</span>}
        </div>
        {msg && <p className={msg.kind === 'ok' ? 'ok' : 'error'} style={{ display: 'flex', gap: '0.5rem', marginBottom: 0 }}>{msg.kind === 'ok' ? <CircleCheck size={17} style={{ flex: 'none', marginTop: 2 }} /> : <CircleAlert size={17} style={{ flex: 'none', marginTop: 2 }} />} {msg.text}</p>}
        <p className="muted small" style={{ marginBottom: 0 }}>Neue Abwesenheiten, Genehmigungen und Stornos werden sofort übertragen (bei Störungen automatisch wiederholt). Zusätzlich gleicht die App stündlich alles ab – auch wenn ein Termin in Outlook von Hand gelöscht wurde.</p>
      </Card>

      <Card title="Einrichtung in Microsoft 365 (einmalig)">
        <ol className="steps">
          <li><strong>App registrieren:</strong> Microsoft Entra ID → App-Registrierungen → Neue Registrierung, Name z. B. „Steuer-Pause Zeit“ (nur dieses Verzeichnis). Auf der Übersicht stehen <em>Anwendungs-ID (Client)</em> und <em>Verzeichnis-ID (Mandant)</em> – beide oben eintragen.</li>
          <li><strong>Berechtigung:</strong> API-Berechtigungen → Berechtigung hinzufügen → Microsoft Graph → <strong>Anwendungsberechtigungen</strong> → <code>Calendars.ReadWrite</code> → „Administratorzustimmung erteilen“.</li>
          <li><strong>Secret:</strong> Zertifikate &amp; Geheimnisse → Neuer geheimer Clientschlüssel. Den <strong>Wert</strong> sofort kopieren (er wird nur einmal angezeigt) und oben eintragen.</li>
          <li><strong>Zugriff auf ein Postfach beschränken (wichtig):</strong> Ohne Beschränkung dürfte die App die Kalender <em>aller</em> Postfächer ändern. In Exchange Online PowerShell:
            <pre className="code" tabIndex={0}>{`New-DistributionGroup -Name "SteuerPause-Zeit-Kalender" -Type Security -Members abwesenheit@firma.de
New-ApplicationAccessPolicy -AppId <Anwendungs-ID> -PolicyScopeGroupId SteuerPause-Zeit-Kalender@firma.de -AccessRight RestrictAccess -Description "Steuer-Pause Zeit: nur Abwesenheitskalender"
Test-ApplicationAccessPolicy -Identity abwesenheit@firma.de -AppId <Anwendungs-ID>`}</pre>
            Die Richtlinie wirkt ggf. erst nach einigen Minuten. Microsoft führt dafür auch „RBAC for Applications“ ein – bitte die aktuelle Microsoft-Dokumentation beachten.</li>
          <li><strong>Server:</strong> Die Umgebungsvariable <code>SECRETS_KEY</code> (langer zufälliger Text) muss gesetzt sein, damit das Secret in Produktion verschlüsselt gespeichert werden kann.</li>
          <li><strong>Prüfen:</strong> Oben alles eintragen, „Aktivieren“, speichern, dann „Verbindung testen“ und „Jetzt abgleichen“.</li>
        </ol>
      </Card>
    </>
  );
}
