import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { Card, ConfirmDialog, ErrorMsg, Field, useToast } from '../../ui';
import { matchesSearch, BILLING_LABEL, type Billing, centsFromInput, eur, fmtNum, feeCents, fullFeeCents, inputFromCents, numFromInput, rateTxt, tenthOptions, type Service, type ServiceKind, type StandardService, type Tables } from './shared';

const KIND_LABEL: Record<ServiceKind, string> = { fixed: 'Festbetrag', hourly: 'Zeitgebühr / Stunden', stbvv: 'Gebühr nach Gegenstandswert (StBVV)' };
export const useTables = () => useQuery({ queryKey: ['stbvv-tables'], queryFn: () => api<Tables>('/invoicing/stbvv/tables'), staleTime: Infinity });
const rate = (s: { tenthFrom: number | null; tenthTo: number | null; rateBase?: 10 | 20 }) => (s.tenthFrom != null && s.tenthTo != null ? `${rateTxt(s.tenthFrom, s.rateBase)} – ${rateTxt(s.tenthTo, s.rateBase)}` : '');
const inBase = (tenth: number, base: number) => String(Math.round(tenth * base / 10 * 100) / 100).replace('.', ',');

function ServiceDialog({ service, onClose, onSaved }: { service?: Service; onClose: () => void; onSaved: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const [f, setF] = useState({
    name: service?.name ?? '', description: service?.description ?? '', area: service?.area ?? '', kind: (service?.kind ?? 'fixed') as ServiceKind, unit: service?.unit ?? 'Stk.', billing: (service?.billing ?? 'once') as Billing,
    price: inputFromCents(service?.unitPriceCents ?? 0), taxRate: String(service?.taxRate ?? 19), table: (service?.stbvvTable ?? 'A') as 'A' | 'B' | 'C',
    base: String(service?.rateBase ?? 10), from: inBase(service?.tenthFrom ?? 1, service?.rateBase ?? 10), to: inBase(service?.tenthTo ?? 10, service?.rateBase ?? 10), def: inBase(service?.tenthDefault ?? 5, service?.rateBase ?? 10), valueLabel: service?.valueLabel ?? '', valueMin: service?.valueMin != null ? String(service.valueMin) : '', paragraph: service?.paragraph ?? '',
  });
  const [error, setError] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    const body = { name: f.name, description: f.description, area: f.area, kind: f.kind, billing: f.kind === 'stbvv' ? 'once' : f.billing, unit: f.kind === 'stbvv' ? 'Stk.' : f.billing === 'monthly' ? 'Monat' : f.billing === 'yearly' ? 'Jahr' : f.unit, unitPriceCents: f.kind === 'stbvv' ? 0 : centsFromInput(f.price), taxRate: numFromInput(f.taxRate, 19),
      stbvvTable: f.kind === 'stbvv' ? f.table : null, rateBase: Number(f.base), tenthFrom: f.kind === 'stbvv' ? numFromInput(f.from, 1) * 10 / Number(f.base) : null, tenthTo: f.kind === 'stbvv' ? numFromInput(f.to, 10) * 10 / Number(f.base) : null, tenthDefault: f.kind === 'stbvv' ? numFromInput(f.def, 5) * 10 / Number(f.base) : null,
      valueLabel: f.valueLabel, valueMin: f.kind === 'stbvv' && f.valueMin ? numFromInput(f.valueMin) : null, paragraph: f.paragraph };
    try { await api(service ? `/invoicing/services/${service.id}` : '/invoicing/services', { method: service ? 'PATCH' : 'POST', body }); onSaved(); } catch (er) { setError(er); }
  };
  return (
    <dialog ref={ref} className="modal card-modal" aria-label={service ? 'Leistung bearbeiten' : 'Neue Leistung'} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <h2>{service ? 'Leistung bearbeiten' : 'Neue Leistung'}</h2>
      <form className="form two" onSubmit={save}>
        <Field label="Bezeichnung"><input value={f.name} onChange={set('name')} required autoFocus maxLength={200} /></Field>
        <Field label="Bereich (zum Gruppieren)"><input value={f.area} onChange={set('area')} placeholder="z. B. Buchführung" maxLength={100} list="areas" /></Field>
        <Field label="Art der Abrechnung">
          <select value={f.kind} onChange={set('kind')}>{(Object.keys(KIND_LABEL) as ServiceKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
        </Field>
        <Field label="USt.-Satz (%)"><input value={f.taxRate} onChange={set('taxRate')} inputMode="decimal" /></Field>
        {f.kind !== 'stbvv' ? <>
          <Field label={f.kind === 'hourly' ? 'Preis je Einheit (netto, €)' : 'Betrag (netto, €)'}><input value={f.price} onChange={set('price')} inputMode="decimal" /></Field>
          <Field label="Zeitraum der Leistung"><select value={f.billing} onChange={set('billing')}>{(Object.keys(BILLING_LABEL) as Billing[]).map((b) => <option key={b} value={b}>{BILLING_LABEL[b]}</option>)}</select></Field>
          {f.billing === 'once' ? <Field label="Einheit"><input value={f.unit} onChange={set('unit')} placeholder={f.kind === 'hourly' ? 'Std.' : 'Stk.'} maxLength={30} /></Field>
            : <p className="muted small" style={{ alignSelf: 'end' }}>Beim Erstellen der Rechnung gibst du den Zeitraum an (z. B. 4/27 bis 6/27). Die Menge ist dann die Anzahl der {f.billing === 'monthly' ? 'Monate' : 'Jahre'}; der Betrag oben gilt je {f.billing === 'monthly' ? 'Monat' : 'Jahr'}.</p>}
        </> : <>
          <Field label="Gebührentabelle"><select value={f.table} onChange={set('table')}><option value="A">Tabelle A (Beratung)</option><option value="B">Tabelle B (Abschluss)</option><option value="C">Tabelle C (Buchführung)</option></select></Field>
          <Field label="Fundstelle"><input value={f.paragraph} onChange={set('paragraph')} placeholder="§ 24 Abs. 1 Nr. 1 StBVV" maxLength={100} /></Field>
          <Field label="Bruchteil laut Verordnung">
            <select value={f.base} onChange={(e) => { const nb = Number(e.target.value), ob = Number(f.base); const cv = (v: string) => inBase(numFromInput(v, 0) * 10 / ob, nb); setF((x) => ({ ...x, base: String(nb), from: cv(x.from), to: cv(x.to), def: cv(x.def) })); }}>
              <option value="10">Zehntel (x/10)</option><option value="20">Zwanzigstel (x/20, z. B. § 27, § 24 Abs. 1 Nr. 10–15)</option>
            </select>
          </Field>
          <Field label={`Rahmen von (/${f.base})`}><input value={f.from} onChange={set('from')} inputMode="decimal" /></Field>
          <Field label={`Rahmen bis (/${f.base})`}><input value={f.to} onChange={set('to')} inputMode="decimal" /></Field>
          <Field label={`Vorschlag (/${f.base})`}><input value={f.def} onChange={set('def')} inputMode="decimal" /></Field>
          <Field label="Mindest-Gegenstandswert (€)"><input value={f.valueMin} onChange={set('valueMin')} inputMode="decimal" /></Field>
          <label className="field" style={{ gridColumn: '1 / -1' }}><span>Bezeichnung des Gegenstandswerts</span><input value={f.valueLabel} onChange={set('valueLabel')} placeholder="z. B. Summe der positiven Einkünfte" maxLength={200} /></label>
        </>}
        <label className="field" style={{ gridColumn: '1 / -1' }}><span>Beschreibung (erscheint auf der Rechnung)</span><textarea rows={3} value={f.description} onChange={set('description')} maxLength={2000} /></label>
        <div style={{ gridColumn: '1 / -1' }}><ErrorMsg error={error} /></div>
        <div className="row" style={{ gridColumn: '1 / -1', justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => ref.current?.close()}>Abbrechen</button><button className="btn primary">Speichern</button>
        </div>
      </form>
    </dialog>
  );
}

/** Standardkatalog (StBVV): was ist schon übernommen, was nicht – mit Übernehmen je Zeile oder gesammelt */
function CatalogCard({ onImported }: { onImported: () => void }) {
  const toast = useToast();
  const std = useQuery({ queryKey: ['std-services'], queryFn: () => api<StandardService[]>('/invoicing/standard-services') });
  const tables = useTables();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [show, setShow] = useState<'all' | 'open' | 'done'>('all');
  const all = useMemo(() => std.data ?? [], [std.data]);
  const done = all.filter((s) => s.imported).length;
  const groups = useMemo(() => {
    const m = new Map<string, StandardService[]>();
    for (const s of all.filter((x) => (show === 'all' || (show === 'done') === x.imported) && matchesSearch(x, q))) m.set(s.area, [...(m.get(s.area) ?? []), s]);
    return [...m.entries()];
  }, [all, q, show]);
  const toggle = (k: string) => setSel((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const run = async (keys?: string[]) => {
    try { const r = await api<{ imported: number; fromXml: number; stbvv: number; xmlReachable: boolean }>('/invoicing/services/import-standard', { method: 'POST', body: keys ? { keys } : {} }); toast(`${r.imported} Leistungen übernommen.${r.stbvv ? (r.xmlReachable ? ` Gebührenrahmen: ${r.fromXml}/${r.stbvv} aus dem Gesetzes-XML gelesen.` : ' Gesetzes-XML nicht erreichbar – eingebaute Gebührenrahmen verwendet.') : ''}`); setSel(new Set()); onImported(); } catch (e) { toast((e as Error).message, 'error'); }
  };
  return (
    <Card title="Gebührenordnung (StBVV) – Übernahme in den Katalog">
      <p className="muted small">{tables.data ? `${tables.data.source.fassung}, Quelle: gesetze-im-internet.de. ` : ''}Übernommene Leistungen landen in deinem Katalog und lassen sich dort anpassen.</p>
      <div className="std-progress" aria-label={`${done} von ${all.length} übernommen`}>
        <div className="bar"><span style={{ width: `${all.length ? (done / all.length) * 100 : 0}%` }} /></div>
        <strong>{done} von {all.length} übernommen</strong><span className="muted small"> · {all.length - done} noch offen</span>
      </div>
      <div className="row" style={{ flexWrap: 'wrap', margin: '0.6rem 0' }}>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen: Einkommensteuer, § 24, Buchführung …" aria-label="Standard-Leistungen suchen" style={{ flex: 1, minWidth: '14rem' }} />
        <select value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label="Anzeigen"><option value="all">Alle</option><option value="open">Noch nicht übernommen</option><option value="done">Schon übernommen</option></select>
        <button type="button" className="btn" disabled={!sel.size} onClick={() => void run([...sel])}>{sel.size} ausgewählte übernehmen</button>
        <button type="button" className="btn primary" disabled={all.length === done} onClick={() => void run()}>Alle {all.length - done} offenen übernehmen</button>
      </div>
      <div className="std-list">
        {groups.length === 0 && <p className="muted">Nichts gefunden.</p>}
        {groups.map(([area, list]) => (
          <section key={area}>
            <h3 className="sub">{area} <span className="muted small">{list.filter((x) => x.imported).length}/{list.length} übernommen</span></h3>
            {list.map((s) => (
              <label key={s.key} className={`std-row ${s.imported ? 'done' : ''}`}>
                <input type="checkbox" disabled={s.imported} checked={s.imported || sel.has(s.key)} onChange={() => toggle(s.key)} />
                <span style={{ flex: 1 }}><strong>{s.name}</strong><span className="muted small"> {s.paragraph}{s.kind === 'stbvv' && s.stbvvTable ? ` · Tabelle ${s.stbvvTable} · ${rate({ tenthFrom: s.tenthFrom ?? null, tenthTo: s.tenthTo ?? null, rateBase: s.rateBase })}` : s.kind === 'hourly' ? ' · nach Zeitaufwand' : s.unitPriceCents ? ` · ${eur(s.unitPriceCents)}` : ''}</span></span>
                {s.imported ? <span className="badge approved">Übernommen</span> : <><span className="badge pending">Offen</span><button type="button" className="btn small" onClick={(e) => { e.preventDefault(); void run([s.key]); }}>Übernehmen</button></>}
              </label>
            ))}
          </section>
        ))}
      </div>
    </Card>
  );
}

/** Gebührenrechner (StBVV): Tabelle, Gegenstandswert, Zehntel → Gebühr */
function Calculator_() {
  const tables = useTables();
  const [table, setTable] = useState<'A' | 'B' | 'C'>('A');
  const [value, setValue] = useState('50000');
  const [tenth, setTenth] = useState(3);
  const t = tables.data?.tables[table];
  const v = numFromInput(value.replace(/\./g, ''));
  const full = t ? fullFeeCents(t, v) : 0;
  return (
    <Card title="Gebührenrechner (StBVV)">
      <div className="form two">
        <Field label="Tabelle"><select value={table} onChange={(e) => setTable(e.target.value as 'A' | 'B' | 'C')}><option value="A">A – Beratung</option><option value="B">B – Abschluss</option><option value="C">C – Buchführung</option></select></Field>
        <Field label="Gegenstandswert (€)"><input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" /></Field>
        <Field label="Zehntel"><select value={tenth} onChange={(e) => setTenth(Number(e.target.value))}>{tenthOptions(0.5, 30, tenth).map((x) => <option key={x} value={x}>{fmtNum(x)}/10</option>)}</select></Field>
        <div className="calc-out"><div className="muted small">Volle Gebühr (10/10)</div><strong>{eur(full)}</strong><div className="muted small" style={{ marginTop: '0.4rem' }}>Gebühr bei {fmtNum(tenth)}/10</div><strong className="big">{t ? eur(feeCents(t, v, tenth)) : '–'}</strong></div>
      </div>
    </Card>
  );
}

export function ServicesTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/invoicing/services') });
  const [edit, setEdit] = useState<Service | 'new' | null>(null);
  const [del, setDel] = useState<Service | null>(null);
  const [delAll, setDelAll] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['services'] }); void qc.invalidateQueries({ queryKey: ['std-services'] }); };
  const groups = useMemo(() => { const m = new Map<string, Service[]>(); const fav = (list.data ?? []).filter((s) => s.favorite); if (fav.length) m.set('★ Favoriten', fav); for (const s of (list.data ?? []).filter((x) => !x.favorite)) m.set(s.area || 'Ohne Bereich', [...(m.get(s.area || 'Ohne Bereich') ?? []), s]); return [...m.entries()]; }, [list.data]);
  const toggleFav = async (s: Service) => { try { await api(`/invoicing/services/${s.id}`, { method: 'PATCH', body: { favorite: !s.favorite } }); refresh(); } catch (e) { toast((e as Error).message, 'error'); } };
  const removeAll = async () => { try { const r = await api<{ deleted: number }>('/invoicing/services', { method: 'DELETE' }); setDelAll(false); refresh(); toast(`${r.deleted} Leistungen gelöscht.`); } catch (e) { setDelAll(false); toast((e as Error).message, 'error'); } };
  const remove = async (s: Service) => { try { await api(`/invoicing/services/${s.id}`, { method: 'DELETE' }); setDel(null); refresh(); } catch (e) { setDel(null); toast((e as Error).message, 'error'); } };
  return (
    <>
      <div className="abs-toolbar">
        <div className="abs-title"><h2>Leistungen</h2><span className="muted small">Eigener Katalog – Festbeträge, Zeitgebühren und Gebühren nach Gegenstandswert (StBVV)</span></div>
        <div className="row">{!!list.data?.length && <button type="button" className="btn danger" onClick={() => setDelAll(true)}><Trash2 size={16} /> Alle Leistungen löschen</button>}<button type="button" className="btn primary" onClick={() => setEdit('new')}><Plus size={17} /> Neue Leistung</button></div>
      </div>
      <Card>
        {list.data && list.data.length === 0 ? <div className="empty"><strong>Noch keine Leistungen</strong><span>Lege eigene Leistungen an oder übernimm unten die Standard-Leistungen nach StBVV.</span></div> : groups.map(([area, items]) => (
          <section key={area} className="svc-group">
            <h3 className="sub">{area}</h3>
            <div className="table-wrap"><table className="abs-table"><tbody>
              {items.map((s) => (
                <tr key={s.id} className={s.active ? '' : 'dim'}>
                  <td><strong>{s.name}</strong>{s.source === 'standard' && <span className="badge brand" style={{ marginLeft: '0.4rem' }}>Standard</span>}{s.paragraph && <div className="muted small">{s.paragraph}</div>}</td>
                  <td>{s.kind === 'stbvv' ? <span>Tabelle {s.stbvvTable} · {rate(s)}{s.valueMin ? <div className="muted small">ab {eur(s.valueMin * 100)} Gegenstandswert</div> : null}</span> : s.kind === 'hourly' ? `${eur(s.unitPriceCents)} / ${s.unit}` : s.billing === 'monthly' ? `${eur(s.unitPriceCents)} je Monat` : s.billing === 'yearly' ? `${eur(s.unitPriceCents)} je Jahr` : eur(s.unitPriceCents)}</td>
                  <td className="num nowrap"><button type="button" className={`icon-btn fav${s.favorite ? ' on' : ''}`} aria-pressed={!!s.favorite} aria-label={s.favorite ? `${s.name} aus Favoriten entfernen` : `${s.name} zu Favoriten`} title={s.favorite ? 'Favorit' : 'Als Favorit markieren'} onClick={() => void toggleFav(s)}><Star size={16} /></button><button type="button" className="icon-btn" aria-label={`${s.name} bearbeiten`} onClick={() => setEdit(s)}><Pencil size={16} /></button><button type="button" className="icon-btn" aria-label={`${s.name} löschen`} onClick={() => setDel(s)}><Trash2 size={16} /></button></td>
                </tr>
              ))}
            </tbody></table></div>
          </section>
        ))}
      </Card>
      <CatalogCard onImported={refresh} />
      <Calculator_ />
      {edit && <ServiceDialog service={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} />}
      {delAll && <ConfirmDialog title="Alle Leistungen löschen?" confirmLabel="Alle löschen" onCancel={() => setDelAll(false)} onConfirm={() => void removeAll()}><p>Der gesamte Katalog ({list.data?.length ?? 0} Leistungen) wird gelöscht. Bereits geschriebene Rechnungen und Vorlagen bleiben unverändert. Die Standard-Leistungen lassen sich danach wieder übernehmen.</p></ConfirmDialog>}
      {del && <ConfirmDialog title={`Leistung „${del.name}“ löschen?`} onCancel={() => setDel(null)} onConfirm={() => void remove(del)}><p>Bereits geschriebene Rechnungen bleiben unverändert.</p></ConfirmDialog>}
      <span hidden><Calculator size={1} /></span>
    </>
  );
}
