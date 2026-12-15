import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, ShieldAlert, Upload } from 'lucide-react';
import { useState } from 'react';
import { api, dateDE } from '../../api';
import { Card, ConfirmDialog, ErrorMsg, Field, useToast } from '../../ui';

interface Cert { configured: boolean; subject?: string; issuer?: string; fingerprint?: string; validTo?: string; selfSigned?: boolean; expired?: boolean }
interface All { total: number; okCount: number; problems: { number: string | null; id: string; problems: string[] }[]; headChain: string | null }
interface Up { sha256: string; size: number; match: { number: string | null; kind: string } | null; signature: { signed: boolean; intact: boolean; signer?: string } }

const b64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = () => rej(r.error); r.readAsDataURL(f); });

/** Dokumentensicherheit: Signatur-Zertifikat für die Rechnungs-PDFs und Prüffunktionen */
export function DocSecurityCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const cert = useQuery({ queryKey: ['inv-cert'], queryFn: () => api<Cert>('/invoicing/signing') });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [all, setAll] = useState<All | null>(null);
  const [up, setUp] = useState<Up | null>(null);
  const [rm, setRm] = useState(false);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(e); } finally { setBusy(false); } };
  const refresh = () => qc.invalidateQueries({ queryKey: ['inv-cert'] });
  const c = cert.data;
  return (
    <Card title="Dokumentensicherheit (Signatur und Prüfung)">
      <p className="muted small">Jede freigegebene Rechnung (und Stornorechnung) wird als PDF archiviert, mit einer SHA-256-Prüfsumme versehen und mit den vorherigen Rechnungen verkettet. Mit einem Zertifikat wird das PDF zusätzlich digital signiert: Jede spätere Änderung macht die Signatur ungültig, was PDF-Programme wie Adobe Reader anzeigen.</p>
      {c?.configured ? (
        <div className="notice tip" style={{ display: 'block' }}>
          <strong>Zertifikat: {c.subject}</strong>{c.expired && <span className="badge rejected" style={{ marginLeft: '0.5rem' }}>abgelaufen</span>}
          <div className="muted small">Aussteller: {c.issuer} · gültig bis {c.validTo ? dateDE(c.validTo.slice(0, 10)) : ''} · {c.selfSigned ? 'selbstsigniert (schützt vor Veränderung, ist aber keiner Zertifizierungsstelle bekannt – Adobe zeigt „Identität unbekannt“)' : 'von einer Zertifizierungsstelle ausgestellt'}</div>
          <div className="row" style={{ marginTop: '0.5rem' }}><button type="button" className="btn ghost-danger" onClick={() => setRm(true)}>Zertifikat entfernen</button></div>
        </div>
      ) : <p className="notice">Noch kein Zertifikat: Rechnungen werden archiviert und mit Prüfsumme versehen, aber nicht signiert.</p>}
      <div className="form two" style={{ marginTop: '0.8rem' }}>
        <div style={{ gridColumn: '1 / -1' }}><strong className="small">{c?.configured ? 'Zertifikat ersetzen' : 'Zertifikat einrichten'}</strong></div>
        <div style={{ gridColumn: '1 / -1' }}>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => { await api('/invoicing/signing/generate', { method: 'POST', body: {} }); await refresh(); toast('Eigenes Zertifikat erzeugt.'); })}><ShieldCheck size={16} /> Eigenes Zertifikat erzeugen</button>
          <span className="muted small" style={{ marginLeft: '0.6rem' }}>sofort einsatzbereit, 10 Jahre gültig</span>
        </div>
        <Field label="Eigenes Zertifikat hochladen (.p12 / .pfx)"><input type="file" accept=".p12,.pfx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <Field label="Passwort der Zertifikatsdatei"><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" /></Field>
        <div style={{ gridColumn: '1 / -1' }}>
          <button type="button" className="btn" disabled={busy || !file || !pw} onClick={() => void run(async () => { await api('/invoicing/signing/upload', { method: 'POST', body: { p12Base64: await b64(file!), password: pw } }); setFile(null); setPw(''); await refresh(); toast('Zertifikat gespeichert.'); })}><Upload size={16} /> Hochladen und verwenden</button>
          <span className="muted small" style={{ marginLeft: '0.6rem' }}>Für ein von Adobe als vertrauenswürdig erkanntes Siegel braucht es ein Zertifikat einer Zertifizierungsstelle (z. B. qualifiziertes Siegel).</span>
        </div>
      </div>
      <hr style={{ margin: '1rem 0', border: 0, borderTop: '1px solid var(--border)' }} />
      <strong className="small">Prüfen</strong>
      <div className="row" style={{ flexWrap: 'wrap', margin: '0.4rem 0', alignItems: 'center' }}>
        <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => setAll(await api<All>('/invoicing/verify-all')))}><ShieldCheck size={16} /> Alle archivierten Dokumente prüfen</button>
        <label className="btn"><Upload size={16} /> PDF-Datei prüfen<input type="file" accept="application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(async () => setUp(await api<Up>('/invoicing/verify-upload', { method: 'POST', body: { fileBase64: await b64(f) } }))); }} /></label>
      </div>
      {all && (all.problems.length === 0
        ? <p className="badge approved"><ShieldCheck size={13} /> Alle {all.total} Dokumente sind unverändert (Prüfsumme, Signatur, Verkettung).</p>
        : <div className="error"><p><ShieldAlert size={14} /> {all.problems.length} von {all.total} Dokumenten mit Auffälligkeiten:</p><ul>{all.problems.map((p) => <li key={p.id}><strong>{p.number ?? p.id}</strong>: {p.problems.join(' ')}</li>)}</ul></div>)}
      {all?.headChain && <p className="muted small">Kettenwert (hier extern notieren, um nachträgliches Löschen oder Ersetzen nachweisen zu können): <code>{all.headChain}</code></p>}
      {up && (
        <div className={up.match ? 'badge approved' : 'badge rejected'} style={{ display: 'block', padding: '0.5rem 0.8rem', borderRadius: 12 }}>
          {up.match ? <>Die Datei ist <strong>identisch</strong> mit dem archivierten Dokument {up.match.kind === 'storno' ? 'Stornorechnung' : 'Rechnung'} <strong>{up.match.number}</strong>.</> : <>Die Datei stimmt mit <strong>keinem</strong> archivierten Dokument überein (verändert oder fremd).</>}
          <div className="small">SHA-256: <code>{up.sha256}</code>{up.signature.signed ? ` · Signatur ${up.signature.intact ? 'gültig' : 'UNGÜLTIG'}${up.signature.signer ? ` (${up.signature.signer})` : ''}` : ' · nicht signiert'}</div>
        </div>
      )}
      <ErrorMsg error={error} />
      {rm && <ConfirmDialog title="Zertifikat entfernen?" confirmLabel="Entfernen" onCancel={() => setRm(false)} onConfirm={() => void run(async () => { await api('/invoicing/signing', { method: 'DELETE' }); setRm(false); await refresh(); })}><p>Neue Rechnungen werden dann nicht mehr signiert. Bereits signierte PDFs bleiben gültig.</p></ConfirmDialog>}
    </Card>
  );
}
