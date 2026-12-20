import { useQuery } from '@tanstack/react-query';
import { ChevronRight, FileDown, Folder, FolderOpen, Lock, ShieldCheck } from 'lucide-react';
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
        <div className="row"><input type="search" placeholder="Mandant, Rechnungsnummer …" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Dokumente suchen" /><button type="button" className="btn" disabled={checking} onClick={() => void verify()}><ShieldCheck size={16} /> Archiv prüfen</button></div>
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
                        <span className="muted small dms-sha" title={`SHA-256 ${d.sha256 ?? ''}`}>{d.sha256?.slice(0, 10)}…</span>
                        <a className="btn small" href={`/api/dms/documents/${d.type}/${d.id}/download`} download><FileDown size={14} /> Herunterladen</a>
                      </div>
                    ))}
                  </div>
                ))}
              </details>
            ))}
          </details>
        ))}
      </div>
    </div>
  );
}
