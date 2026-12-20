import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { Card, ConfirmDialog, ErrorMsg, Field, useToast } from '../../ui';
import { centsFromInput, eur, inputFromCents, numFromInput, rateTxt, type InvoiceTemplate, type Service } from '../invoices/shared';

type Item = InvoiceTemplate['items'][number];
const blank = (): Item => ({ title: '', description: '', quantity: 1, unit: 'Stk.', unitPriceCents: 0, discountPct: 0, taxRate: 19, stbvv: null, serviceId: null });
const itemSum = (items: Item[]) => items.reduce((a, i) => a + Math.round((i.quantity ?? 1) * (i.unitPriceCents ?? 0) * (1 - (i.discountPct ?? 0) / 100)), 0);

function TemplateDialog({ tpl, services, onClose, onSaved }: { tpl?: InvoiceTemplate; services: Service[]; onClose: () => void; onSaved: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const [f, setF] = useState({ name: tpl?.name ?? '', description: tpl?.description ?? '', title: tpl?.title ?? '', intro: tpl?.intro ?? '', outro: tpl?.outro ?? '' });
  const [items, setItems] = useState<Item[]>(tpl?.items ?? []);
  const [error, setError] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const upd = (i: number, patch: Partial<Item>) => setItems((a) => a.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const addService = (id: string) => {
    const s = services.find((x) => x.id === id);
    if (s) setItems((a) => [...a, { ...blank(), serviceId: s.id, title: s.name, description: s.description, unit: s.unit, unitPriceCents: s.unitPriceCents, taxRate: s.taxRate }]);
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    const body = { ...f, discountPct: tpl?.discountPct ?? 0, discountCents: tpl?.discountCents ?? 0, items: items.map((i) => ({ ...i, quantity: i.quantity ?? 1, unit: i.unit ?? 'Stk.', unitPriceCents: i.unitPriceCents ?? 0, discountPct: i.discountPct ?? 0, taxRate: i.taxRate ?? 19 })) };
    try { await api(tpl ? `/invoicing/templates/${tpl.id}` : '/invoicing/templates', { method: tpl ? 'PATCH' : 'POST', body }); onSaved(); } catch (er) { setError(er); }
  };
  return (
    <dialog ref={ref} className="modal card-modal" aria-label={tpl ? 'Vorlage bearbeiten' : 'Neue Vorlage'} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <h2>{tpl ? 'Vorlage bearbeiten' : 'Neue Vorlage'}</h2>
      <form className="form two" onSubmit={save}>
        <Field label="Name (z. B. BWA, Jahresabschluss)"><input value={f.name} onChange={set('name')} required autoFocus maxLength={100} /></Field>
        <Field label="Kurzbeschreibung"><input value={f.description} onChange={set('description')} maxLength={300} /></Field>
        <Field label="Rechnungstitel (leer = Standard)"><input value={f.title} onChange={set('title')} maxLength={80} placeholder="z. B. Rechnung Jahresabschluss" /></Field>
        <div />
        <label className="field" style={{ gridColumn: '1 / -1' }}><span>Einleitungstext (leer = Standard aus den Einstellungen)</span><textarea rows={2} value={f.intro} onChange={set('intro')} maxLength={3000} /></label>
        <label className="field" style={{ gridColumn: '1 / -1' }}><span>Schlusstext (leer = Standard aus den Einstellungen)</span><textarea rows={2} value={f.outro} onChange={set('outro')} maxLength={3000} /></label>
        <div style={{ gridColumn: '1 / -1' }}>
          <h3 className="sub">Positionen</h3>
          {items.length === 0 && <p className="muted small">Noch keine Positionen. Füge Leistungen aus dem Katalog hinzu, zum Beispiel eine Pauschale, die immer dabei sein soll.</p>}
          {items.map((it, i) => (
            <div key={i} className="tpl-item">
              <input value={it.title} onChange={(e) => upd(i, { title: e.target.value })} placeholder="Bezeichnung" aria-label={`Bezeichnung Position ${i + 1}`} required maxLength={300} style={{ flex: 3, minWidth: '10rem' }} />
              {it.stbvv ? <span className="muted small" style={{ flex: 2 }}>Gebühr nach StBVV (Tabelle {it.stbvv.table}, {rateTxt(it.stbvv.tenth, it.stbvv.base)}) – Gegenstandswert in der Rechnung</span> : <>
                <input value={String(it.quantity ?? 1).replace('.', ',')} onChange={(e) => upd(i, { quantity: numFromInput(e.target.value, 1) })} aria-label={`Menge Position ${i + 1}`} inputMode="decimal" style={{ width: '4.5rem' }} />
                <input value={it.unit ?? 'Stk.'} onChange={(e) => upd(i, { unit: e.target.value })} aria-label={`Einheit Position ${i + 1}`} style={{ width: '4.5rem' }} maxLength={30} />
                <input value={inputFromCents(it.unitPriceCents ?? 0)} onChange={(e) => upd(i, { unitPriceCents: centsFromInput(e.target.value) })} aria-label={`Einzelpreis Position ${i + 1}`} inputMode="decimal" style={{ width: '6.5rem' }} />
              </>}
              <button type="button" className="icon-btn" aria-label={`Position ${i + 1} entfernen`} onClick={() => setItems((a) => a.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
            </div>
          ))}
          <div className="row" style={{ marginTop: '0.5rem', flexWrap: 'wrap' }}>
            <select value="" onChange={(e) => { addService(e.target.value); e.target.value = ''; }} aria-label="Leistung aus dem Katalog hinzufügen">
              <option value="">+ Leistung aus dem Katalog …</option>
              {services.filter((s) => s.kind !== 'stbvv' && s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <button type="button" className="btn" onClick={() => setItems((a) => [...a, blank()])}><Plus size={16} /> Freie Position</button>
            <span className="muted small" style={{ marginLeft: 'auto' }}>Summe netto: {eur(itemSum(items))}</span>
          </div>
        </div>
        <div style={{ gridColumn: '1 / -1' }}><ErrorMsg error={error} /></div>
        <div className="row" style={{ gridColumn: '1 / -1', justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button><button className="btn primary">Speichern</button>
        </div>
      </form>
    </dialog>
  );
}

/** Rechnungsvorlagen („Standard-Rechnungen“) anlegen und pflegen */
export function TemplatesTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: ['inv-templates'], queryFn: () => api<InvoiceTemplate[]>('/invoicing/templates') });
  const services = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/invoicing/services') });
  const [edit, setEdit] = useState<InvoiceTemplate | 'new' | null>(null);
  const [del, setDel] = useState<InvoiceTemplate | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['inv-templates'] });
  const remove = async (t: InvoiceTemplate) => { try { await api(`/invoicing/templates/${t.id}`, { method: 'DELETE' }); setDel(null); refresh(); } catch (e) { setDel(null); toast((e as Error).message, 'error'); } };
  return (
    <>
      <div className="abs-toolbar">
        <div className="abs-title"><h2>Rechnungsvorlagen</h2><span className="muted small">Standard-Rechnungen mit Texten und Positionen – bei „Neue Rechnung“ auswählbar</span></div>
        <button type="button" className="btn primary" onClick={() => setEdit('new')}><Plus size={17} /> Neue Vorlage</button>
      </div>
      <Card>
        {list.data && list.data.length === 0 ? <div className="empty"><strong>Noch keine Vorlagen</strong><span>Lege zum Beispiel „BWA“ oder „Jahresabschluss“ an, mit Pauschalen, die immer dabei sein sollen. Oder speichere eine vorhandene Rechnung über „Als Vorlage speichern“.</span><button type="button" className="btn primary" onClick={() => setEdit('new')}><Plus size={16} /> Neue Vorlage</button></div> : (
          <div className="table-wrap"><table className="abs-table"><tbody>
            {(list.data ?? []).map((t) => (
              <tr key={t.id}>
                <td><strong>{t.name}</strong>{t.description && <div className="muted small">{t.description}</div>}</td>
                <td className="muted small">{t.items.length} {t.items.length === 1 ? 'Position' : 'Positionen'}: {t.items.slice(0, 3).map((i) => i.title).join(', ')}{t.items.length > 3 ? ' …' : ''}</td>
                <td className="num nowrap">{eur(itemSum(t.items))} netto</td>
                <td className="num nowrap"><button type="button" className="icon-btn" aria-label={`${t.name} bearbeiten`} onClick={() => setEdit(t)}><Pencil size={16} /></button><button type="button" className="icon-btn" aria-label={`${t.name} löschen`} onClick={() => setDel(t)}><Trash2 size={16} /></button></td>
              </tr>
            ))}
          </tbody></table></div>
        )}
      </Card>
      {edit && <TemplateDialog tpl={edit === 'new' ? undefined : edit} services={services.data ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} />}
      {del && <ConfirmDialog title={`Vorlage „${del.name}“ löschen?`} onCancel={() => setDel(null)} onConfirm={() => void remove(del)}><p>Bereits angelegte Rechnungen bleiben unverändert.</p></ConfirmDialog>}
    </>
  );
}
