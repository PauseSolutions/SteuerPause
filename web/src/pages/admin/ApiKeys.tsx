import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, dateTimeDE } from '../../api';
import { Card, ConfirmDialog, ErrorMsg, useToast } from '../../ui';

interface ApiKey { id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null; createdBy: string; createdByName: string }
type Created = ApiKey & { key: string };

/** API-Schlüssel für Automatisierungen (n8n, Skripte): jede Teamleitung sieht alle und kann sie anlegen und widerrufen */
export function ApiKeysTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const keys = useQuery({ queryKey: ['apikeys'], queryFn: () => api<ApiKey[]>('/api-keys') });
  const [name, setName] = useState('');
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoke, setRevoke] = useState<ApiKey | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true); setError(null);
    try {
      const c = await api<Created>('/api-keys', { method: 'POST', body: { name } });
      setCreated(c); setName(''); setCopied(false);
      void qc.invalidateQueries({ queryKey: ['apikeys'] });
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const doRevoke = async (k: ApiKey) => {
    try { await api(`/api-keys/${k.id}`, { method: 'DELETE' }); setRevoke(null); toast('Schlüssel widerrufen.'); void qc.invalidateQueries({ queryKey: ['apikeys'] }); } catch (e) { setRevoke(null); toast((e as Error).message, 'error'); }
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { window.prompt('Schlüssel kopieren', text); }
  };

  return (
    <>
      <Card title="API-Schlüssel">
        <p className="muted">Mit einem API-Schlüssel können Skripte und Werkzeuge (z. B. n8n) das Portal bedienen, ohne dass jemand sein Passwort weitergibt. Ein Schlüssel handelt <strong>wie die Person, die ihn erstellt hat</strong> (Teamleitung, voller Zugriff). Alle Teamleitungen sehen alle Schlüssel und können sie widerrufen; ein widerrufener Schlüssel funktioniert sofort nicht mehr. Der vollständige Schlüssel wird <strong>nur einmal beim Anlegen</strong> angezeigt.</p>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void create(); }} style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <label className="field grow" style={{ minWidth: '16rem' }}>Name des neuen Schlüssels
            <input value={name} maxLength={80} placeholder="z. B. n8n Clockodo-Abgleich" onChange={(e) => setName(e.target.value)} required />
          </label>
          <button className="btn primary" disabled={busy || !name.trim()}>Schlüssel erstellen</button>
        </form>
        <ErrorMsg error={error} />
        {created && (
          <div className="key-new" role="status">
            <strong>Neuer Schlüssel „{created.name}“ – jetzt kopieren, er wird nicht noch einmal angezeigt:</strong>
            <div className="key-box"><code>{created.key}</code><button type="button" className="btn sm" onClick={() => void copy(created.key)}>{copied ? <><Check size={14} /> Kopiert</> : <><Copy size={14} /> Kopieren</>}</button></div>
            <p className="muted small" style={{ margin: 0 }}>Verwendung: Kopfzeile <code>Authorization: Bearer &lt;Schlüssel&gt;</code> bei Aufrufen an <code>{window.location.origin}/api/…</code> (siehe API-Dokumentation). Schlüssel nie in Chats, E-Mails oder Code ablegen.</p>
          </div>
        )}
      </Card>
      <Card title={`Vorhandene Schlüssel (${keys.data?.length ?? 0})`}>
        {keys.data?.length === 0 && <p className="muted" style={{ margin: 0 }}>Noch keine API-Schlüssel.</p>}
        {!!keys.data?.length && (
          <div className="table-wrap">
            <table className="keys-table">
              <thead><tr><th>Name</th><th>Schlüssel</th><th>Erstellt von</th><th>Erstellt am</th><th>Zuletzt benutzt</th><th aria-label="Aktionen" /></tr></thead>
              <tbody>
                {keys.data.map((k) => (
                  <tr key={k.id}>
                    <td><strong>{k.name}</strong></td>
                    <td><code>{k.prefix}…</code></td>
                    <td>{k.createdByName}</td>
                    <td>{dateTimeDE(k.createdAt)}</td>
                    <td>{k.lastUsedAt ? dateTimeDE(k.lastUsedAt) : <span className="muted">noch nie</span>}</td>
                    <td className="num"><button type="button" className="btn ghost-danger sm" onClick={() => setRevoke(k)}><Trash2 size={14} /> Widerrufen</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {revoke && (
        <ConfirmDialog title={`Schlüssel „${revoke.name}“ widerrufen?`} confirmLabel="Widerrufen" onCancel={() => setRevoke(null)} onConfirm={() => void doRevoke(revoke)}>
          <p>Alles, was diesen Schlüssel verwendet (z. B. ein n8n-Workflow), bekommt sofort „nicht angemeldet“ und läuft nicht mehr, bis ein neuer Schlüssel eingetragen wird.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
