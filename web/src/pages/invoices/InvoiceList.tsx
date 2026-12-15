import { useQuery } from '@tanstack/react-query';
import { Copy, FileText, LayoutTemplate, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, dateDE } from '../../api';
import { useToast } from '../../ui';
import { useUrlParam } from '../../urlState';
import { eur, statusLabel, type InvoiceRow, type InvoiceTemplate, type Summary } from './shared';

const FILTERS = [['alle', 'Alle'], ['draft', 'Entwürfe'], ['review', 'Zur Freigabe'], ['open', 'Offen'], ['overdue', 'Überfällig'], ['paid', 'Bezahlt'], ['cancelled', 'Storniert'], ['storno', 'Stornorechnungen']] as const;

/** Neue Rechnung: leer, aus einer Vorlage oder als Kopie einer früheren Rechnung */
function NewInvoiceDialog({ onClose, onPick }: { onClose: () => void; onPick: (kind: 'blank' | 'template' | 'copy', id?: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const tpl = useQuery({ queryKey: ['inv-templates'], queryFn: () => api<InvoiceTemplate[]>('/invoicing/templates') });
  const recent = useQuery({ queryKey: ['invoices', 'recent'], queryFn: () => api<InvoiceRow[]>('/invoicing/invoices?') });
  const [copyId, setCopyId] = useState('');
  return (
    <dialog ref={ref} className="modal card-modal" aria-label="Neue Rechnung" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <h2>Neue Rechnung</h2>
      <div className="new-inv">
        <button type="button" className="opt" onClick={() => onPick('blank')}><strong><FileText size={15} /> Leere Rechnung</strong><span className="muted small">Ohne Positionen, mit den Standardtexten aus den Einstellungen</span></button>
        {(tpl.data ?? []).map((t) => (
          <button key={t.id} type="button" className="opt" onClick={() => onPick('template', t.id)}>
            <strong><LayoutTemplate size={15} /> {t.name}</strong>
            <span className="muted small">{t.description || `${t.items.length} Positionen`}{t.description ? ` · ${t.items.length} Positionen` : ''}</span>
          </button>
        ))}
        {tpl.data && tpl.data.length === 0 && <p className="muted small">Noch keine Vorlagen. Die Teamleitung legt sie unter Einstellungen → Rechnungsvorlagen an.</p>}
      </div>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 1 }}><span><Copy size={13} /> Frühere Rechnung kopieren</span>
          <select value={copyId} onChange={(e) => setCopyId(e.target.value)}><option value="">Rechnung wählen …</option>{(recent.data ?? []).slice(0, 50).map((r) => <option key={r.id} value={r.id}>{r.number ?? 'Entwurf'} – {r.customerName || 'ohne Kunde'} – {eur(r.grossCents)}</option>)}</select>
        </label>
        <button type="button" className="btn" disabled={!copyId} onClick={() => onPick('copy', copyId)}>Kopieren</button>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: '0.8rem' }}><button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button></div>
    </dialog>
  );
}

export function InvoiceList() {
  const navigate = useNavigate();
  const toast = useToast();
  const [status, setStatus] = useUrlParam('status', 'alle');
  const [q, setQ] = useUrlParam('q', '');
  const ready = useQuery({ queryKey: ['inv-ready'], queryFn: () => api<{ ready: boolean; missing: string[] }>('/invoicing/readiness') });
  const sum = useQuery({ queryKey: ['inv-summary'], queryFn: () => api<Summary>('/invoicing/summary') });
  const list = useQuery({ queryKey: ['invoices', status, q], queryFn: () => api<InvoiceRow[]>(`/invoicing/invoices?${status !== 'alle' ? `status=${status}&` : ''}${q ? `q=${encodeURIComponent(q)}` : ''}`) });
  const [pick, setPick] = useState(false);
  const create = async (kind: 'blank' | 'template' | 'copy', id?: string) => {
    try {
      const inv = kind === 'copy' ? await api<{ id: string }>(`/invoicing/invoices/${id}/duplicate`, { method: 'POST', body: {} }) : await api<{ id: string }>('/invoicing/invoices', { method: 'POST', body: kind === 'template' ? { templateId: id } : {} });
      navigate(`/rechnungen/${inv.id}`);
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  const s = sum.data;
  return (
    <>
      <div className="abs-toolbar">
        <div className="abs-title"><h2>Rechnungen</h2><span className="muted small">Rechnungen schreiben, zur Freigabe abgeben, freigeben und versenden</span></div>
        <button type="button" className="btn primary" disabled={ready.data ? !ready.data.ready : false} onClick={() => setPick(true)}><Plus size={17} /> Neue Rechnung</button>
      </div>
      {ready.data && !ready.data.ready && <p className="notice" role="alert">Neue Rechnungen sind erst möglich, wenn die Angaben für die E-Rechnung vollständig sind. Es fehlen: <strong>{ready.data.missing.join(', ')}</strong>. <Link to="/einstellungen/rechnungen" className="link">Zu den Einstellungen</Link></p>}
      <div className="abs-kpis inv-kpis">
        <div className="kpi"><div className="muted small">Offen</div><div className="big">{eur(s?.openCents ?? 0)}</div><div className="muted small">{s?.openCount ?? 0} Rechnungen</div></div>
        <div className="kpi"><div className="muted small">Überfällig</div><div className={`big ${s?.overdueCount ? 'neg' : ''}`}>{eur(s?.overdueCents ?? 0)}</div><div className="muted small">{s?.overdueCount ?? 0} Rechnungen</div></div>
        <div className="kpi"><div className="muted small">Umsatz {new Date().getFullYear()} (netto)</div><div className="big">{eur(s?.yearNetCents ?? 0)}</div><div className="muted small">brutto {eur(s?.yearGrossCents ?? 0)}</div></div>
        <div className="kpi"><div className="muted small">Zur Freigabe</div><div className={`big ${s?.reviewCount ? 'warn' : ''}`}>{s?.reviewCount ?? 0}</div><div className="muted small">{s?.draftCount ?? 0} Entwürfe</div></div>
      </div>
      <section className="card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: '0.8rem' }}>
          <div className="abs-filter" role="group" aria-label="Status filtern" style={{ margin: 0 }}>
            {FILTERS.map(([k, l]) => <button key={k} type="button" className={status === k ? 'on' : ''} aria-pressed={status === k} onClick={() => setStatus(k)}>{l}</button>)}
          </div>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen: Nummer, Kunde, Zeichen …" aria-label="Rechnungen suchen" style={{ minWidth: '16rem' }} />
        </div>
        {list.data && list.data.length === 0 ? (
          <div className="empty"><strong>Keine Rechnungen gefunden</strong><span>Lege mit „Neue Rechnung“ die erste an.</span></div>
        ) : (
          <div className="table-wrap">
            <table className="abs-table inv-table">
              <thead><tr><th>Nummer</th><th>Kunde</th><th>Erstellt von</th><th>Datum</th><th>Fällig</th><th className="num">Betrag</th><th>Status</th></tr></thead>
              <tbody>
                {(list.data ?? []).map((r) => {
                  const st = r.overdue ? 'overdue' : r.status;
                  return (
                    <tr key={r.id}>
                      <td><Link className="link" to={`/rechnungen/${r.id}`}><strong>{r.number ?? 'Entwurf'}</strong></Link></td>
                      <td>{r.customerName || <span className="muted">–</span>}{r.reference && <div className="muted small">{r.reference}</div>}</td>
                      <td>{r.createdByName || <span className="muted">–</span>}</td>
                      <td>{dateDE(r.issueDate)}</td>
                      <td>{r.dueDate ? dateDE(r.dueDate) : '–'}</td>
                      <td className="num"><strong>{eur(r.grossCents)}</strong></td>
                      <td><span className={`badge inv-${st}`}>{r.kind === 'storno' ? 'Storno' : statusLabel[st]}</span>{r.returned && <span className="badge inv-returned">Überarbeiten</span>}{r.sentAt && <span className="badge inv-sent">Versendet</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {pick && <NewInvoiceDialog onClose={() => setPick(false)} onPick={(k, id) => { setPick(false); void create(k, id); }} />}
    </>
  );
}
