import { useState } from 'react';
import { BadgeCheck, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, dateDE } from '../../api';
import { Card } from '../../ui';

export interface VerifyResult { archived: boolean; ok: boolean; problems: string[]; sha256?: string; signature?: { signed: boolean; intact: boolean; signer?: string }; checkedAt?: string }

/** Prüfsumme, Signatur und Prüfknopf einer archivierten Rechnung */
export function IntegrityPanel({ id, sha, chain, signedBy, archivedAt }: { id: string; sha?: string | null; chain?: string | null; signedBy?: string | null; archivedAt?: string | null }) {
  const [res, setRes] = useState<VerifyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!sha) return null;
  const run = async () => { setBusy(true); setErr(''); try { setRes(await api<VerifyResult>(`/invoicing/invoices/${id}/verify`)); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return (
    <Card title="Dokumentensicherheit">
      <p className="muted small">Das PDF wurde beim Freigeben{archivedAt ? ` am ${dateDE(archivedAt.slice(0, 10))}` : ''} archiviert und ist unveränderlich. Jeder Abruf liefert genau diese Datei.</p>
      <dl className="integrity">
        <dt>Prüfsumme (SHA-256)</dt><dd><code>{sha}</code></dd>
        <dt>Digitale Signatur</dt><dd>{signedBy ? <><BadgeCheck size={14} /> signiert mit Zertifikat „{signedBy}“</> : <span className="muted">nicht signiert (Zertifikat unter Einstellungen → Rechnungen einrichten)</span>}</dd>
        {chain && <><dt>Verkettung</dt><dd><code>{chain.slice(0, 24)}…</code></dd></>}
      </dl>
      <div className="row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={busy} onClick={() => void run()}><ShieldCheck size={16} /> Dokument prüfen</button>
        {res && (res.ok
          ? <span className="badge approved"><ShieldCheck size={13} /> Unverändert – Prüfsumme{res.signature?.signed ? ', Signatur' : ''} und Verkettung stimmen</span>
          : <span className="badge rejected"><ShieldAlert size={13} /> Prüfung fehlgeschlagen</span>)}
      </div>
      {res && !res.ok && <ul className="error">{res.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      {err && <p className="error">{err}</p>}
    </Card>
  );
}
