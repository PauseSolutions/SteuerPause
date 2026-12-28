import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { Card, ConfirmDialog, ErrorMsg, Field, useToast } from '../../ui';
import { useUrlParam } from '../../urlState';
import { FromClientDialog } from './CustomerTimes';
import type { Customer } from './shared';

const EMPTY = { number: '', name: '', contact: '', street: '', zip: '', city: '', country: 'Deutschland', email: '', phone: '', vatId: '', leitwegId: '', notes: '' };

/** Dialog zum Anlegen/Bearbeiten eines Kunden (auch aus dem Rechnungseditor) */
export function CustomerDialog({ customer, onClose, onSaved }: { customer?: Customer; onClose: () => void; onSaved: (c: Customer) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const [f, setF] = useState({ ...EMPTY, ...(customer ?? {}) });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    const { number, name, contact, street, zip, city, country, email, phone, vatId, leitwegId, notes } = f;
    try { onSaved(await api<Customer>(customer ? `/invoicing/customers/${customer.id}` : '/invoicing/customers', { method: customer ? 'PATCH' : 'POST', body: { number, name, contact, street, zip, city, country, email, phone, vatId, leitwegId, notes } })); } catch (er) { setError(er); } finally { setBusy(false); }
  };
  return (
    <dialog ref={ref} className="modal card-modal" aria-label={customer ? 'Kunde bearbeiten' : 'Neuer Kunde'} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <h2>{customer ? 'Kunde bearbeiten' : 'Neuer Kunde'}</h2>
      <form className="form two" onSubmit={save}>
        <Field label="Name / Firma"><input value={f.name} onChange={set('name')} required autoFocus maxLength={200} /></Field>
        <Field label="Kundennummer (leer = automatisch)"><input value={f.number} onChange={set('number')} maxLength={40} /></Field>
        <Field label="Ansprechpartner"><input value={f.contact} onChange={set('contact')} maxLength={200} /></Field>
        <Field label="Straße und Hausnummer"><input value={f.street} onChange={set('street')} maxLength={200} /></Field>
        <Field label="PLZ"><input value={f.zip} onChange={set('zip')} maxLength={20} /></Field>
        <Field label="Ort"><input value={f.city} onChange={set('city')} maxLength={100} /></Field>
        <Field label="Land"><input value={f.country} onChange={set('country')} maxLength={80} /></Field>
        <Field label="USt-IdNr."><input value={f.vatId} onChange={set('vatId')} maxLength={30} /></Field>
        <Field label="Leitweg-ID (nur Behörden)"><input value={f.leitwegId} onChange={set('leitwegId')} maxLength={50} placeholder="z. B. 991-12345-67" /></Field>
        <Field label="E-Mail"><input type="email" value={f.email} onChange={set('email')} maxLength={200} /></Field>
        <Field label="Telefon"><input value={f.phone} onChange={set('phone')} maxLength={60} /></Field>
        <label className="field" style={{ gridColumn: '1 / -1' }}><span>Notizen</span><textarea rows={3} value={f.notes} onChange={set('notes')} maxLength={2000} /></label>
        <div style={{ gridColumn: '1 / -1' }}><ErrorMsg error={error} /></div>
        <div className="row" style={{ gridColumn: '1 / -1', justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button>
          <button className="btn primary" disabled={busy}>Speichern</button>
        </div>
      </form>
    </dialog>
  );
}

export function CustomersPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useUrlParam('q', '');
  const list = useQuery({ queryKey: ['customers', q], queryFn: () => api<Customer[]>(`/invoicing/customers?archived=true${q ? `&q=${encodeURIComponent(q)}` : ''}`) });
  const [edit, setEdit] = useState<Customer | 'new' | null>(null);
  const [del, setDel] = useState<Customer | null>(null);
  const [fromClient, setFromClient] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['customers'] }); };
  const archive = async (c: Customer) => { try { await api(`/invoicing/customers/${c.id}`, { method: 'PATCH', body: { archived: !c.archived } }); refresh(); } catch (e) { toast((e as Error).message, 'error'); } };
  const remove = async (c: Customer) => {
    try { await api(`/invoicing/customers/${c.id}`, { method: 'DELETE' }); setDel(null); refresh(); } catch (e) { setDel(null); toast((e as Error).message, 'error'); }
  };
  return (
    <>
      <div className="abs-toolbar">
        <div className="abs-title"><h2>Kunden</h2><span className="muted small">Mandanten und Rechnungsempfänger</span></div>
        <div className="row"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen …" aria-label="Kunden suchen" /><button type="button" className="btn" onClick={() => setFromClient(true)}>Aus Mandant übernehmen</button><button type="button" className="btn primary" onClick={() => setEdit('new')}><Plus size={17} /> Neuer Kunde</button></div>
      </div>
      <Card>
        {list.data && list.data.length === 0 ? <div className="empty"><strong>Noch keine Kunden</strong><span>Lege den ersten Kunden an – oder direkt beim Schreiben einer Rechnung.</span></div> : (
          <div className="table-wrap">
            <table className="abs-table">
              <thead><tr><th>Nr.</th><th>Name</th><th>Anschrift</th><th>Kontakt</th><th aria-label="Aktionen" /></tr></thead>
              <tbody>
                {(list.data ?? []).map((c) => (
                  <tr key={c.id} className={c.archived ? 'dim' : ''}>
                    <td className="nowrap">{c.number}</td>
                    <td><strong>{c.name}</strong>{c.archived && <span className="badge cancelled" style={{ marginLeft: '0.4rem' }}>archiviert</span>}{c.clientId && <span className="badge" style={{ marginLeft: '0.4rem' }} title="Mit einem Mandanten der Zeiterfassung verknüpft – bei der Rechnung werden gebuchte Zeiten angezeigt">Mandant</span>}{c.contact && <div className="muted small">{c.contact}</div>}</td>
                    <td>{[c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '–'}</td>
                    <td>{c.email || <span className="badge" title="Ohne E-Mail-Adresse: Rechnungen gehen auf Papier (keine E-Rechnung)">Papierrechnung</span>}{c.phone && <div className="muted small">{c.phone}</div>}</td>
                    <td className="num nowrap">
                      <button type="button" className="icon-btn" aria-label={`${c.name} bearbeiten`} onClick={() => setEdit(c)}><Pencil size={16} /></button>
                      <button type="button" className="link" onClick={() => void archive(c)}>{c.archived ? 'Wiederherstellen' : 'Archivieren'}</button>
                      <button type="button" className="icon-btn" aria-label={`${c.name} löschen`} onClick={() => setDel(c)}><Trash2 size={16} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {fromClient && <FromClientDialog onClose={() => setFromClient(false)} onPicked={() => { setFromClient(false); refresh(); }} />}
      {edit && <CustomerDialog customer={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} />}
      {del && <ConfirmDialog title={`Kunde „${del.name}“ löschen?`} confirmLabel="Löschen" onCancel={() => setDel(null)} onConfirm={() => void remove(del)}><p>Hat der Kunde schon Rechnungen, lässt er sich nur archivieren.</p></ConfirmDialog>}
    </>
  );
}
