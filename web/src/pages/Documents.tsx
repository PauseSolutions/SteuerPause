import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Copy, Eye, FileDown, FileSearch, Folder, FolderOpen, Lock, ShieldCheck, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, dateDE } from '../api';
import { ErrorMsg, useToast } from '../ui';
import { eur } from './invoices/shared';

interface Doc { type: 'invoice' | 'reminder'; id: string; kind: 'invoice' | 'storno' | 'reminder'; title: string; date: string; year: string; customerNumber: string; customerName: string; invoiceNumber: string; sha256: string | null; size: number; grossCents: number | null; signed: boolean }

const KIND: Record<Doc['kind'], string> = { invoice: 'Rechnungen', storno: 'Stornorechnungen', reminder: 'Mahnungen' };
const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;

/** Dokumentenablage (nur Chef): alle festgeschriebenen Dokumente nach Mandant und Jahr; nur ansehen und herunterladen */
export function DocumentsPage() {
  const toast = useToast();
  const q = useQuery({ queryKey: ['dms'], queryFn: () => api<{ documents: Doc[] }>('/dms/documents') });
  const [search, setSearch] = useState('');
  const [checking, setChecking] = useState(false);
  const [view, setView] = useState<Doc | null>(null);
  const copy = (h: string) => { void navigator.clipboard?.writeText(h).then(() => toast('Prüfsumme kopiert.', 'info'), () => toast('Kopieren nicht möglich.', 'error')); };
  /** Lokale Datei prüfen: SHA-256 im Browser berechnen und mit der Ablage vergleichen (die Datei verlässt den Rechner nicht) */
  const checkFile = async (f: File | undefined) => {
    if (!f) return;
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const hit = docs?.find((d) => d.sha256 === h);
    toast(hit ? `Echt: Die Datei stimmt exakt mit „${hit.title}“ (${hit.customerName}) aus der Ablage überein.` : 'Keine Übereinstimmung: Diese Datei ist nicht in der Ablage oder wurde verändert.', hit ? 'info' : 'error');
  };
  const docs = q.data?.documents;
  const tree = useMemo(() => {
    const term = search.trim().toLowerCase();
    const m = new Map<string, { label: string; years: Map<string, Doc[]> }>();
    for (const d of docs ?? []) {
      if (term && !`${d.customerName} ${d.customerNumber} ${d.title} ${d.invoiceNumber}`.toLowerCase().includes(term)) continue;
      const key = d.customerNumber || d.customerName;
      const f = m.get(key) ?? { label: `${d.customerNumber ? `${d.customerNumber} · ` : ''}${d.customerName}`, years: new Map() };
      f.years.set(d.year, [...(f.years.get(d.year) ?? []), d]);
      m.set(key, f);
    }
    return [...m.values()].sort((a, b) => a.label.localeCompare(b.label, 'de'));
  }, [docs, search]);
  const verify = async () => {
    setChecking(true);
    try { const r = await api<{ checked: number; ok: boolean; bad: { title: string }[] }>('/dms/verify'); toast(r.ok ? `Alle ${r.checked} Dokumente sind unverändert (Prüfsumme stimmt).` : `ACHTUNG: ${r.bad.length} Dokument(e) weichen ab: ${r.bad.map((b) => b.title).join(', ')}`, r.ok ? 'info' : 'error'); } catch (e) { toast((e as Error).message, 'error'); }
    setChecking(false);
  };
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem' }}>
        <div><h2 style={{ margin: 0 }}>Dokumente</h2><p className="muted small" style={{ margin: 0 }}><Lock size={13} style={{ verticalAlign: '-2px' }} /> Festgeschrieben und automatisch abgelegt: Rechnungen, Stornorechnungen und Mahnungen. Nur Ansehen und Herunterladen – kein Löschen, kein Ändern. Gespeichert in der Datenbank.</p></div>
        <div className="row"><input type="search" placeholder="Mandant, Rechnungsnummer …" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Dokumente suchen" /><label className="btn" style={{ cursor: 'pointer' }}><FileSearch size={16} /> Datei prüfen<input type="file" accept="application/pdf" hidden onChange={(e) => { void checkFile(e.target.files?.[0]); e.target.value = ''; }} /></label><button type="button" className="btn" disabled={checking} onClick={() => void verify()}><ShieldCheck size={16} /> Archiv prüfen</button></div>
      </div>
      <ErrorMsg error={q.error} />
      {q.isLoading && <p className="center">Lädt …</p>}
      {docs && !tree.length && <p className="muted">Noch keine Dokumente abgelegt. Sie erscheinen hier automatisch, sobald eine Rechnung freigegeben oder eine Mahnung erstellt wird.</p>}
      <div className="dms-tree">
        {tree.map((f) => (
          <details key={f.label} open={!!search || tree.length === 1}>
            <summary><ChevronRight size={14} className="chev" /><Folder size={17} className="closed" /><FolderOpen size={17} className="opened" /> <strong>{f.label}</strong> <span className="muted small">{[...f.years.values()].reduce((n, l) => n + l.length, 0)} Dokumente</span></summary>
            {[...f.years.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([year, list]) => (
              <details key={year} className="dms-year" open={!!search || f.years.size === 1}>
                <summary><ChevronRight size={14} className="chev" /><Folder size={16} className="closed" /><FolderOpen size={16} className="opened" /> {year}</summary>
                {(['invoice', 'storno', 'reminder'] as const).filter((k) => list.some((d) => d.kind === k)).map((k) => (
                  <div key={k} className="dms-group">
                    <div className="muted small dms-group-title">{KIND[k]}</div>
                    {list.filter((d) => d.kind === k).map((d) => (
                      <div key={d.id} className="dms-doc">
                        <span className="dms-title">{d.title}</span>
                        <span className="muted small">{dateDE(d.date)}{d.grossCents != null ? ` · ${eur(d.grossCents)}` : ''} · {kb(d.size)}{d.signed ? ' · signiert' : ''}</span>
                        <span className="dms-actions">
                          <button type="button" className="btn small" onClick={() => setView(d)}><Eye size={14} /> Ansehen</button>
                          <a className="btn small" href={`/api/dms/documents/${d.type}/${d.id}/download`} download><FileDown size={14} /> Herunterladen</a>
                        </span>
                        {d.sha256 && <span className="dms-hash"><span className="muted small">SHA-256</span> <code>{d.sha256}</code> <button type="button" className="btn small" onClick={() => copy(d.sha256!)} aria-label="Prüfsumme kopieren"><Copy size={13} /></button></span>}
                      </div>
                    ))}
                  </div>
                ))}
              </details>
            ))}
          </details>
        ))}
      </div>
      {view && (
        <dialog ref={(el) => { if (el && !el.open) el.showModal(); }} className="modal dms-view" aria-label={view.title} onClose={() => setView(null)}>
          <div className="row" style={{ justifyContent: 'space-between' }}><strong>{view.title}</strong><button type="button" className="btn small" onClick={() => setView(null)} aria-label="Schließen"><X size={14} /></button></div>
          {view.sha256 && <div className="dms-hash"><span className="muted small">SHA-256</span> <code>{view.sha256}</code> <button type="button" className="btn small" onClick={() => copy(view.sha256!)} aria-label="Prüfsumme kopieren"><Copy size={13} /></button></div>}
          <iframe title={view.title} src={`/api/dms/documents/${view.type}/${view.id}/download?inline=1`} />
        </dialog>
      )}
    </div>
  );
}
