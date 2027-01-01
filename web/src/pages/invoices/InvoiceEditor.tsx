import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, Copy, FileDown, LayoutTemplate, Mail, Plus, Search, Send, Trash2, Undo2, UserPlus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, dateDE, type Me } from '../../api';
import { ConfirmDialog, DateField, ErrorMsg, useToast } from '../../ui';
import { CustomerDialog } from './Customers';
import { CustomerTimes, FromClientDialog } from './CustomerTimes';
import { IntegrityPanel } from './Integrity';
import { EventsPanel, NoteDialog, SendDialog } from './Workflow';
import { PayBadge, StageBadge } from './StatusBadges';
import { ReminderCard } from './Reminders';
import { useTables } from './Services';
import {
  centsFromInput, eur, feeCents, fmtNum, parseMonthInput, parseYearInput, periodCount, periodLabel, periodShow, periodUnitName, type ItemPeriod, inputFromCents, numFromInput, payOf, rateTxt, tenthOptions, totals, itemNet, fullFeeCents,
  matchesSearch, type Customer, type InvoiceDto, type ItemDto, type Service, type StbvvInfo, type Tables,
} from './shared';

interface EditItem {
  key: string; serviceId: string | null; title: string; description: string; qty: string; unit: string; price: string; discount: string; tax: string;
  stbvv: (StbvvInfo & { valueStr: string; base?: 10 | 20; from: number | null; to: number | null; valueMin: number | null; override: boolean }) | null;
  /** Leistungszeitraum: 'none' = einmalig; sonst „von/bis“ als Text (4/27, 04/2027 …) */
  pUnit: 'none' | 'month' | 'year'; pFrom: string; pTo: string;
}
/** Eingabe → Zeitraum (null, wenn unvollständig/ungültig) */
const periodOf = (i: Pick<EditItem, 'pUnit' | 'pFrom' | 'pTo'>): ItemPeriod | null => {
  if (i.pUnit === 'none') return null;
  const parse = i.pUnit === 'month' ? parseMonthInput : parseYearInput;
  const from = parse(i.pFrom), to = parse(i.pTo);
  return from && to ? { unit: i.pUnit, from, to } : null;
};
const periodProblem = (i: EditItem): string | null => {
  if (i.pUnit === 'none') return null;
  const p = periodOf(i);
  if (!p) return i.pUnit === 'month' ? 'Bitte Monate eingeben, z. B. 4/27 bis 6/27.' : 'Bitte Jahre eingeben, z. B. 2026 bis 2026.';
  if (periodCount(p) < 1) return '„bis“ muss gleich oder nach „von“ liegen.';
  if (periodCount(p) > 120) return 'Höchstens 120 Monate/Jahre.';
  return null;
};
interface Settings { defaults: { taxRate: number; smallBusiness: boolean }; company: { name: string }; workflow: { printMail: string; eInvoice: boolean } }

let seq = 0;
const newKey = () => `k${++seq}`;
const toEdit = (i: ItemDto, svc?: Service): EditItem => ({
  pUnit: i.period?.unit ?? 'none', pFrom: i.period ? periodShow(i.period, i.period.from) : '', pTo: i.period ? periodShow(i.period, i.period.to) : '',
  key: newKey(), serviceId: i.serviceId, title: i.title, description: i.description, qty: fmtNum(i.quantity), unit: i.unit, price: inputFromCents(i.unitPriceCents), discount: i.discountPct ? fmtNum(i.discountPct) : '', tax: fmtNum(i.taxRate),
  stbvv: i.stbvv ? { ...i.stbvv, valueStr: inputFromCents(Math.round(i.stbvv.value * 100)).replace(/,00$/, ''), from: svc?.tenthFrom ?? null, to: svc?.tenthTo ?? null, valueMin: svc?.valueMin ?? null, override: false } : null,
});
const fromEdit = (i: EditItem, tables?: Tables): ItemDto => {
  const base = { serviceId: i.serviceId, title: i.title, description: i.description, quantity: numFromInput(i.qty, 1), unit: i.unit, discountPct: numFromInput(i.discount, 0), taxRate: numFromInput(i.tax, 19) };
  if (i.stbvv) {
    const { valueStr: _v, from: _f, to: _t, valueMin: _m, override, ...s } = i.stbvv;
    const fee = tables ? feeCents(tables.tables[s.table], s.value, s.tenth) : 0;
    return { ...base, quantity: override ? base.quantity : 1, unitPriceCents: override ? centsFromInput(i.price) : fee, stbvv: s, priceOverride: override } as ItemDto & { priceOverride: boolean };
  }
  const period = periodOf(i);
  if (period && periodCount(period) >= 1) return { ...base, quantity: periodCount(period), unit: periodUnitName(period), unitPriceCents: centsFromInput(i.price), stbvv: null, period };
  return { ...base, unitPriceCents: centsFromInput(i.price), stbvv: null };
};

function CatalogDialog({ onClose, onPick }: { onClose: () => void; onPick: (s: Service) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/invoicing/services') });
  const groups = useMemo(() => {
    // Reihenfolge: Favoriten, dann selbst angelegte, dann die übernommenen Standard-Leistungen (je Gruppe nach Bereich)
    const hit = (list.data ?? []).filter((x) => x.active && matchesSearch(x, q));
    const byArea = (a: Service, b: Service) => (a.area || '').localeCompare(b.area || '', 'de') || a.name.localeCompare(b.name, 'de');
    const out: [string, Service[]][] = [
      ['★ Favoriten', hit.filter((x) => x.favorite).sort(byArea)],
      ['Eigene Leistungen', hit.filter((x) => !x.favorite && x.source === 'custom').sort(byArea)],
      ['Weitere Leistungen (Standard)', hit.filter((x) => !x.favorite && x.source !== 'custom').sort(byArea)],
    ];
    return out.filter(([, l]) => l.length);
  }, [list.data, q]);
  return (
    <dialog ref={ref} className="modal card-modal std-modal" aria-label="Leistung aus Katalog" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <h2>Leistung aus dem Katalog</h2>
      <div className="row" style={{ margin: '0.4rem 0' }}><Search size={16} className="muted" /><input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen … (Name oder Fundstelle, z. B. 34 Absatz 3)" aria-label="Leistung suchen" style={{ flex: 1 }} /></div>
      <div className="std-list">
        {list.data && list.data.length === 0 && <p className="muted">Der Katalog ist leer. Lege unter <Link to="/einstellungen/leistungen" className="link">Einstellungen → Leistungen</Link> eigene an oder übernimm die Standard-Leistungen nach StBVV.</p>}
        {groups.map(([area, items]) => (
          <section key={area}>
            <h3 className="sub">{area}</h3>
            {items.map((s) => (
              <button key={s.id} type="button" className="std-row pick" onClick={() => { onPick(s); ref.current?.close(); }}>
                <span><strong>{s.name}</strong>{s.area && <span className="badge" style={{ marginLeft: '0.4rem' }}>{s.area}</span>}<span className="muted small"> {s.paragraph}{s.kind === 'stbvv' ? ` · Tabelle ${s.stbvvTable} · ${rateTxt(s.tenthFrom ?? 0, s.rateBase)}–${rateTxt(s.tenthTo ?? 0, s.rateBase)}` : ` · ${eur(s.unitPriceCents)}${s.kind === 'hourly' ? ` / ${s.unit}` : ''}`}</span></span>
              </button>
            ))}
          </section>
        ))}
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: '0.8rem' }}><button type="button" className="btn" onClick={() => ref.current?.close()}>Schließen</button></div>
    </dialog>
  );
}

export function InvoiceEditor({ me }: { me: Me }) {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const inv = useQuery({ queryKey: ['invoice', id], queryFn: () => api<InvoiceDto>(`/invoicing/invoices/${id}`) });
  const customers = useQuery({ queryKey: ['customers', ''], queryFn: () => api<Customer[]>('/invoicing/customers') });
  const services = useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/invoicing/services') });
  const ready = useQuery({ queryKey: ['inv-ready'], queryFn: () => api<{ ready: boolean; missing: string[] }>('/invoicing/readiness') });
  const settings = useQuery({ queryKey: ['inv-settings'], queryFn: () => api<Settings>('/invoicing/settings') });
  const tables = useTables();

  const [f, setF] = useState<{ customerId: string; issueDate: string; serviceFrom: string; serviceTo: string; dueDate: string; title: string; reference: string; intro: string; outro: string; discKind: 'pct' | 'amount'; discVal: string } | null>(null);
  const [items, setItems] = useState<EditItem[]>([]);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [newCustomer, setNewCustomer] = useState(false);
  const [fromClient, setFromClient] = useState(false);
  const [confirm, setConfirm] = useState<'finalize' | 'delete' | 'cancel' | 'submit' | 'return' | 'send' | 'template' | null>(null);
  const loaded = useRef('');

  useEffect(() => {
    const d = inv.data; if (!d || !services.data) return;
    if (loaded.current === `${d.id}:${d.updatedAt ?? ''}` && f) return;
    loaded.current = `${d.id}:${d.updatedAt ?? ''}`;
    setF({ customerId: d.customerId ?? '', issueDate: d.issueDate, serviceFrom: d.serviceFrom ?? '', serviceTo: d.serviceTo ?? '', dueDate: d.dueDate ?? '', title: d.title, reference: d.reference, intro: d.intro, outro: d.outro, discKind: d.discountCents && !d.discountPct ? 'amount' : 'pct', discVal: d.discountPct ? fmtNum(d.discountPct) : d.discountCents ? inputFromCents(d.discountCents) : '' });
    setItems(d.items.map((i) => toEdit(i, services.data.find((s) => s.id === i.serviceId))));
    setDirty(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- nur bei neuem Stand vom Server
  }, [inv.data, services.data]);

  /** Formular zum Bearbeiten (Entwurf oder zur Freigabe vorliegend – je nach Recht), sonst nur Ansicht */
  const draft = !!inv.data?.can?.edit;
  const inFlow = inv.data?.status === 'draft' || inv.data?.status === 'review';
  const selCust = customers.data?.find((c) => c.id === f?.customerId);
  const custMissing = selCust ? [!selCust.street.trim() && 'Straße', !selCust.zip.trim() && 'PLZ', !selCust.city.trim() && 'Ort', !selCust.country.trim() && 'Land'].filter(Boolean) as string[] : [];
  /** Kleinunternehmer gilt für die ganze Firma (Einstellungen), nicht je Rechnung; abgeschlossene Rechnungen behalten ihren Stand */
  const small = inFlow ? !!settings.data?.defaults.smallBusiness : !!inv.data?.smallBusiness;
  const dtoItems = useMemo(() => items.map((i) => fromEdit(i, tables.data)), [items, tables.data]);
  const discount = useMemo(() => ({ pct: f?.discKind === 'pct' ? Math.min(100, numFromInput(f.discVal)) : 0, cents: f?.discKind === 'amount' ? centsFromInput(f.discVal) : 0 }), [f?.discKind, f?.discVal]);
  const tot = useMemo(() => totals(dtoItems, small, discount), [dtoItems, small, discount]);
  const set = <K extends keyof NonNullable<typeof f>>(k: K, v: NonNullable<typeof f>[K]) => { setF((s) => (s ? { ...s, [k]: v } : s)); setDirty(true); };
  const setItem = (key: string, patch: Partial<EditItem>) => { setItems((l) => l.map((i) => (i.key === key ? { ...i, ...patch } : i))); setDirty(true); };
  const setStbvv = (key: string, patch: Partial<NonNullable<EditItem['stbvv']>>) => { setItems((l) => l.map((i) => (i.key === key && i.stbvv ? { ...i, stbvv: { ...i.stbvv, ...patch } } : i))); setDirty(true); };

  const body = () => ({
    customerId: f!.customerId || null, issueDate: f!.issueDate, serviceFrom: f!.serviceFrom || null, serviceTo: f!.serviceTo || null, dueDate: f!.dueDate || null,
    title: f!.title, reference: f!.reference, intro: f!.intro, outro: f!.outro, smallBusiness: small, discountPct: discount.pct, discountCents: discount.cents, items: dtoItems,
  });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['invoice', id] }); void qc.invalidateQueries({ queryKey: ['invoices'] }); void qc.invalidateQueries({ queryKey: ['inv-summary'] }); };
  const save = async (quiet = false) => {
    const bad = items.map((i, k) => { const m = periodProblem(i); return m ? `Position ${k + 1}: ${m}` : null; }).find(Boolean);
    if (bad) { setError(new Error(bad)); return false; }
    setBusy(true); setError(null);
    try { await api(`/invoicing/invoices/${id}`, { method: 'PUT', body: body() }); setDirty(false); loaded.current = ''; refresh(); if (!quiet) toast('Entwurf gespeichert.'); return true; } catch (e) { setError(e); return false; } finally { setBusy(false); }
  };
  const act = async (path: string, payload?: unknown, msg?: string) => {
    setBusy(true); setError(null);
    try { await api(`/invoicing/invoices/${id}/${path}`, { method: 'POST', body: payload ?? {} }); loaded.current = ''; refresh(); if (msg) toast(msg); return true; } catch (e) { setError(e); return false; } finally { setBusy(false); }
  };
  const [payDlg, setPayDlg] = useState(false);
  const [payDate, setPayDate] = useState('');
  const pdf = async () => { if (draft && dirty && !(await save(true))) return; window.open(`/api/invoicing/invoices/${id}/pdf`, '_blank'); };
  const finalize = async () => { setConfirm(null); if (dirty && !(await save(true))) return; await act('finalize', {}, 'Rechnung freigegeben.'); };
  const submit = async (note: string) => { if (dirty && !(await save(true))) return; if (await act('submit', { note }, 'Zur Freigabe abgegeben.')) setConfirm(null); };
  const giveBack = async (comment: string) => { if (await act('return', { comment }, 'Mit Kommentar zurückgegeben.')) setConfirm(null); };
  const asTemplate = async (name: string) => { try { await api(`/invoicing/templates/from-invoice/${id}`, { method: 'POST', body: { name } }); setConfirm(null); toast('Vorlage gespeichert (Einstellungen → Vorlagen).'); } catch (e) { setError(e); } };
  const cancelInvoice = async (note: string) => {
    setBusy(true); setError(null);
    try { const r = await api<{ stornoId?: string }>(`/invoicing/invoices/${id}/cancel`, { method: 'POST', body: { note } }); setConfirm(null); loaded.current = ''; refresh(); toast('Stornorechnung erstellt.'); if (r.stornoId) navigate(`/rechnungen/${r.stornoId}`); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const duplicate = async () => { try { const n = await api<{ id: string }>(`/invoicing/invoices/${id}/duplicate`, { method: 'POST', body: {} }); navigate(`/rechnungen/${n.id}`); toast('Als neuer Entwurf kopiert.'); } catch (e) { toast((e as Error).message, 'error'); } };
  const remove = async () => { setConfirm(null); try { await api(`/invoicing/invoices/${id}`, { method: 'DELETE' }); refresh(); navigate('/rechnungen'); } catch (e) { setError(e); } };

  const addFromService = (s: Service) => {
    const now = new Date(); const m0 = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const pUnit: EditItem['pUnit'] = s.kind === 'stbvv' ? 'none' : s.billing === 'monthly' ? 'month' : s.billing === 'yearly' ? 'year' : 'none';
    const common = { key: newKey(), serviceId: s.id, title: s.name, description: s.description, discount: '', tax: fmtNum(s.taxRate), pUnit, pFrom: pUnit === 'month' ? m0 : pUnit === 'year' ? String(now.getFullYear()) : '', pTo: pUnit === 'month' ? m0 : pUnit === 'year' ? String(now.getFullYear()) : '' };
    if (s.kind === 'stbvv' && s.stbvvTable) {
      const v = s.valueMin ?? 0;
      setItems((l) => [...l, { ...common, qty: '1', unit: s.unit, price: '0,00', stbvv: { table: s.stbvvTable!, value: v, tenth: s.tenthDefault ?? s.tenthFrom ?? 1, base: s.rateBase ?? 10, paragraph: s.paragraph, valueLabel: s.valueLabel, valueStr: v ? String(v) : '', from: s.tenthFrom, to: s.tenthTo, valueMin: s.valueMin, override: false } }]);
    } else setItems((l) => [...l, { ...common, qty: '1', unit: s.unit, price: inputFromCents(s.unitPriceCents), stbvv: null }]);
    setDirty(true);
  };
  const addFree = () => { setItems((l) => [...l, { key: newKey(), serviceId: null, title: '', description: '', qty: '1', unit: 'Stk.', price: '0,00', discount: '', tax: fmtNum(settings.data?.defaults.taxRate ?? 19), stbvv: null, pUnit: 'none', pFrom: '', pTo: '' }]); setDirty(true); };
  /** § 16 StBVV: Pauschsatz 20 % der Gebühren, höchstens 20 € */
  const addFlat = () => {
    const fees = dtoItems.filter((i) => i.stbvv).reduce((s, i) => s + itemNet(i), 0);
    const cents = Math.min(2000, Math.round(fees * 0.2));
    setItems((l) => [...l, { key: newKey(), serviceId: null, title: 'Entgelte für Post- und Telekommunikation (Pauschale)', description: '§ 16 StBVV: 20 % der Gebühren, höchstens 20 €', qty: '1', unit: 'Pauschal', price: inputFromCents(cents), discount: '', tax: fmtNum(settings.data?.defaults.taxRate ?? 19), stbvv: null, pUnit: 'none', pFrom: '', pTo: '' }]); setDirty(true);
  };
  const move = (k: number, d: -1 | 1) => { setItems((l) => { const a = [...l]; const j = k + d; if (j < 0 || j >= a.length) return a; [a[k], a[j]] = [a[j]!, a[k]!]; return a; }); setDirty(true); };

  if (inv.isError) return <div className="card"><p><strong>Rechnung nicht gefunden.</strong></p><Link className="btn" to="/rechnungen"><ArrowLeft size={16} /> Zur Übersicht</Link></div>;
  if (!inv.data || !f) return <p className="center">Lädt …</p>;
  const d = inv.data;
  const can = d.can ?? { edit: false, delete: false, submit: false, withdraw: false, returnBack: false, approve: false, approveBlockedByFourEyes: false, send: false, markPaid: false, cancel: false, remind: false };
  const lastReturn = d.returned ? [...(d.events ?? [])].reverse().find((e) => e.kind === 'returned') : undefined;
  const pay = payOf(d);
  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <div className="inv-editor">
      <Link to="/rechnungen" className="link emp-back"><ArrowLeft size={15} /> Alle Rechnungen</Link>
      <div className="abs-toolbar">
        <div className="abs-title"><h2>{d.number ? `${d.kind === 'storno' ? 'Stornorechnung' : 'Rechnung'} ${d.number}` : 'Rechnungsentwurf'} {d.kind === 'storno' && <span className="badge pay-cancelled">Storno</span>} {d.delivery === 'print' && <span className="badge" title="Kunde ohne E-Mail-Adresse: Papierrechnung, keine E-Rechnung">Papier</span>}</h2><span className="muted small">{d.customer.name ? `für ${d.customer.name} · ` : ''}{eur(draft ? tot.grossCents : d.grossCents)} brutto</span>
          <div className="inv-status-line" aria-label="Status">
            <div><span className="lbl">Bearbeitung</span><StageBadge r={d} showSent={false} />{d.sentAt && <span className="muted small">versendet am {dateDE(d.sentAt.slice(0, 10))}{d.sentTo ? ` an ${d.sentTo}` : ''}</span>}</div>
            {pay.key !== 'none' && <div><span className="lbl">Zahlung</span><PayBadge r={d} /></div>}
          </div>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => void pdf()}><FileDown size={16} /> {d.xmlAvailable ? 'PDF (ZUGFeRD)' : 'PDF ansehen'}</button>
          {d.xrechnungAvailable && <a className="btn" href={`/api/invoicing/invoices/${id}/xrechnung`} download><FileDown size={16} /> XRechnung (XML)</a>}
          {d.kind !== 'storno' && <button type="button" className="btn" onClick={() => void duplicate()}><Copy size={16} /> Kopieren</button>}
          {me.role === 'chef' && <button type="button" className="btn" onClick={() => setConfirm('template')}><LayoutTemplate size={16} /> Als Vorlage speichern</button>}
          {can.edit && <button type="button" className="btn" disabled={busy || !dirty} onClick={() => void save()}>Speichern</button>}
          {can.submit && <button type="button" className={`btn ${can.approve ? '' : 'primary'}`} disabled={busy} onClick={() => setConfirm('submit')}><Send size={16} /> Zur Freigabe abgeben</button>}
          {can.withdraw && <button type="button" className="btn" disabled={busy} onClick={() => void act('withdraw', {}, 'Zurückgezogen – wieder ein Entwurf.')}><Undo2 size={16} /> Zurückziehen</button>}
          {can.returnBack && <button type="button" className="btn" disabled={busy} onClick={() => setConfirm('return')}><Undo2 size={16} /> Mit Kommentar zurückgeben</button>}
          {can.approve && <button type="button" className="btn primary" disabled={busy} onClick={() => setConfirm('finalize')}><CheckCircle2 size={16} /> Freigeben</button>}
          {can.delete && <button type="button" className="btn ghost-danger" disabled={busy} onClick={() => setConfirm('delete')}><Trash2 size={16} /> Löschen</button>}
          {can.send && <button type="button" className="btn primary" disabled={busy} onClick={() => setConfirm('send')}><Mail size={16} /> {d.sentAt ? 'Erneut senden' : 'Per E-Mail senden'}</button>}
          {can.send && !d.sentAt && <button type="button" className="btn" disabled={busy} onClick={() => void act('mark-sent', {}, 'Als versendet markiert.')}>Als versendet markieren</button>}
          {d.status === 'open' && can.cancel && <button type="button" className="btn ghost-danger" onClick={() => setConfirm('cancel')}>Stornieren</button>}
        </div>
      </div>
      <ErrorMsg error={error} />
      {!draft && d.kind !== 'storno' && (d.status === 'open' || d.status === 'paid') && (
        <section className="card inv-pay-card" aria-label="Zahlung">
          <div>
            <strong>{d.status === 'paid' ? `Bezahlt${d.paidAt ? ` am ${dateDE(d.paidAt)}` : ''}` : pay.key === 'overdue' ? `Überfällig ${pay.detail}` : 'Noch nicht bezahlt'}</strong>
            <div className="muted small">{d.status === 'paid' ? 'Der Zahlungseingang wurde von Hand gebucht.' : `Fällig ${d.dueDate ? dateDE(d.dueDate) : 'ohne Datum'} · ${eur(d.grossCents)}. Den Zahlungseingang trägst du von Hand ein.`}</div>
          </div>
          {can.markPaid && (
            <div className="row" style={{ flexWrap: 'wrap' }}>
              {d.status === 'open' ? <button type="button" className="btn success" disabled={busy} onClick={() => { setPayDate(todayIso); setPayDlg(true); }}>Zahlungseingang buchen</button> : <>
                <button type="button" className="btn" disabled={busy} onClick={() => { setPayDate(d.paidAt ?? todayIso); setPayDlg(true); }}>Zahlungsdatum ändern</button>
                <button type="button" className="btn" disabled={busy} onClick={() => void act('paid', { paid: false }, 'Zahlung zurückgenommen – wieder offen.')}>Zahlung zurücknehmen</button>
              </>}
            </div>
          )}
        </section>
      )}
      {!draft && d.kind !== 'storno' && d.status === 'open' && <ReminderCard id={id} canRemind={!!can.remind} customerEmail={(d.customer as { email?: string }).email} onChanged={refresh} />}
      {payDlg && (
        <dialog ref={(el) => { if (el && !el.open) el.showModal(); }} className="modal" aria-label="Zahlungseingang" onClose={() => setPayDlg(false)}>
          <h2>{d.status === 'paid' ? 'Zahlungsdatum ändern' : 'Zahlungseingang buchen'}</h2>
          <label className="field"><span>Bezahlt am</span><input type="date" value={payDate} min={d.issueDate} max={todayIso} onChange={(e) => setPayDate(e.target.value)} aria-label="Zahlungsdatum" /></label>
          <p className="muted small">Rechnung {d.number}, {eur(d.grossCents)}. Das Datum erscheint in der Liste und im Verlauf.</p>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: '1rem' }}>
            <button type="button" className="btn" onClick={() => setPayDlg(false)}>Abbrechen</button>
            <button type="button" className="btn success" disabled={busy || !payDate} onClick={() => void act('paid', { paid: true, paidAt: payDate }, 'Zahlung gebucht.').then((ok) => { if (ok) setPayDlg(false); })}>Speichern</button>
          </div>
        </dialog>
      )}
      {lastReturn && <p className="notice returned" role="status"><strong>Zurückgegeben von {lastReturn.userName}:</strong> {lastReturn.note}</p>}
      {d.status === 'review' && !can.edit && <p className="notice" role="status">Diese Rechnung liegt zur Freigabe vor{d.createdByName ? ` (erstellt von ${d.createdByName})` : ''}.</p>}
      {can.approveBlockedByFourEyes && <p className="notice" role="status">Vier-Augen-Prinzip: Deine eigene Rechnung gibt eine andere Person frei. Gib sie dafür zur Freigabe ab.</p>}
      {ready.data && !ready.data.ready && (can.submit || can.approve) && <p className="notice" role="alert">Zum Abschließen fehlen in den Einstellungen noch: <strong>{ready.data.missing.join(', ')}</strong>. <Link to="/einstellungen/rechnungen" className="link">Zu den Einstellungen</Link></p>}
      {draft && inFlow && custMissing.length > 0 && <p className="notice">Beim Kunden fehlen noch: <strong>{custMissing.join(', ')}</strong> (für die E-Rechnung nötig).</p>}

      {!draft ? (
        <div className="inv-final">
          <section className="card inv-form">
            <dl className="inv-facts">
              <div><dt>Kunde</dt><dd>{d.customer.name}</dd></div><div><dt>Rechnungsdatum</dt><dd>{dateDE(d.issueDate)}</dd></div>
              <div><dt>Fällig</dt><dd>{d.dueDate ? dateDE(d.dueDate) : '–'}</dd></div><div><dt>Zeichen</dt><dd>{d.reference || '–'}</dd></div>
            </dl>
            <table className="abs-table"><thead><tr><th>Position</th><th className="num">Menge</th><th className="num">Einzelpreis</th><th className="num">Betrag</th></tr></thead><tbody>
              {d.items.map((i) => <tr key={i.id}><td><strong>{i.title}</strong>{i.period && <div className="muted small">{periodLabel(i.period)}</div>}{i.stbvv && <div className="muted small">{i.stbvv.paragraph} · Tabelle {i.stbvv.table} · {rateTxt(i.stbvv.tenth, i.stbvv.base)} · {i.stbvv.valueLabel || 'Gegenstandswert'} {eur(i.stbvv.value * 100)}</div>}</td><td className="num">{fmtNum(i.quantity)} {i.unit}</td><td className="num">{eur(i.unitPriceCents)}</td><td className="num"><strong>{eur(i.netCents ?? 0)}</strong></td></tr>)}
            </tbody></table>
            <div className="inv-totals">
              {(d.discountAmountCents ?? 0) > 0 && <><div><span>Zwischensumme</span><span>{eur(d.subtotalCents ?? d.netCents)}</span></div><div><span>Gesamtrabatt{d.discountPct ? ` ${fmtNum(d.discountPct)} %` : ''}</span><span>−{eur(d.discountAmountCents ?? 0)}</span></div></>}
              <div><span>Netto</span><span>{eur(d.netCents)}</span></div>
              {d.taxBreakdown.map((t) => <div key={t.rate}><span>USt. {fmtNum(t.rate)} %</span><span>{eur(t.taxCents)}</span></div>)}
              <div className="grand"><span>Rechnungsbetrag</span><span>{eur(d.grossCents)}</span></div>
            </div>
          </section>
          <section className="card inv-preview"><iframe title="PDF-Vorschau" src={`/api/invoicing/invoices/${d.id}/pdf#toolbar=0`} /></section>
        </div>
      ) : (
        <section className="card inv-form">
          <div className="form two">
            <label className="field"><span>Kunde</span>
              <span className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
                <select value={f.customerId} onChange={(e) => set('customerId', e.target.value)} style={{ flex: '1 1 12rem', minWidth: 0 }}>
                  <option value="">– Kunde wählen –</option>
                  {(customers.data ?? []).filter((c) => !c.archived || c.id === f.customerId).map((c) => <option key={c.id} value={c.id}>{c.missing?.length ? '⚠ ' : ''}{c.name}{c.city ? ` (${c.city})` : ''}{c.email?.trim() ? '' : ' · Papier'}</option>)}
                </select>
                <button type="button" className="btn" onClick={() => setNewCustomer(true)}><UserPlus size={15} /> Neu</button>
                <button type="button" className="btn" onClick={() => setFromClient(true)} title="Alle Mandanten der Zeiterfassung durchsuchen und als Kunden wählen">Mandant wählen</button>
              </span>
            </label>
            <label className="field"><span>Titel</span><input value={f.title} onChange={(e) => set('title', e.target.value)} maxLength={80} /></label>
            <div className="field"><span>Rechnungsdatum</span><DateField value={f.issueDate} onChange={(v) => set('issueDate', v)} label="Rechnungsdatum" required /></div>
            <div className="field"><span>Zahlbar bis</span><DateField value={f.dueDate} onChange={(v) => set('dueDate', v)} label="Zahlbar bis" /></div>
            <div className="field"><span>Leistungszeitraum von</span><DateField value={f.serviceFrom} onChange={(v) => set('serviceFrom', v)} label="Leistungszeitraum von" /></div>
            <div className="field"><span>Leistungszeitraum bis</span><DateField value={f.serviceTo} onChange={(v) => set('serviceTo', v)} label="Leistungszeitraum bis" /></div>
            <label className="field"><span>Ihr Zeichen / Referenz</span><input value={f.reference} onChange={(e) => set('reference', e.target.value)} maxLength={120} /></label>
            <label className="field" style={{ gridColumn: '1 / -1' }}><span>Einleitung</span><textarea rows={3} value={f.intro} onChange={(e) => set('intro', e.target.value)} maxLength={3000} /></label>
          </div>

          {selCust?.missing?.length ? <p className="notice" role="alert">Rechnung an „{selCust.name}“ ist noch nicht möglich – beim Kunden fehlen: <strong>{selCust.missing.join(', ')}</strong>. <Link to="/rechnungen/kunden" className="link">Kunden ergänzen</Link></p> : null}
          {selCust && !selCust.missing?.length && !selCust.email?.trim() && (
            <p className="notice tip" role="status"><span><strong>Papierrechnung:</strong> „{selCust.name}“ hat keine E-Mail-Adresse. Die Rechnung wird deshalb <strong>keine E-Rechnung</strong> (normales PDF). Beim Versenden geht sie {settings.data?.workflow.printMail ? <>an <strong>{settings.data.workflow.printMail}</strong> zum Ausdrucken („Bitte ausdrucken und verschicken“)</> : <>zum Ausdrucken an eine Adresse, die noch fehlt – bitte unter <Link to="/einstellungen/rechnungen" className="link">Einstellungen → Rechnungen</Link> eintragen</>}.</span></p>
          )}
          {selCust && <CustomerTimes customer={selCust} serviceFrom={f.serviceFrom} serviceTo={f.serviceTo} />}

          <h3 className="sub" style={{ marginTop: '1.2rem' }}>Positionen</h3>
          <div className="inv-items">
            {items.length === 0 && <p className="muted">Noch keine Positionen. Füge Leistungen aus dem Katalog hinzu oder schreibe eine freie Position.</p>}
            {items.map((it, k) => {
              const dto = dtoItems[k]!;
              const s = it.stbvv;
              const tbl = s && tables.data ? tables.data.tables[s.table] : undefined;
              const full = s && tbl ? fullFeeCents(tbl, s.value) : 0;
              return (
                <div key={it.key} className="inv-item">
                  <div className="inv-item-head">
                    <span className="n">{k + 1}</span>
                    <input className="grow" value={it.title} onChange={(e) => setItem(it.key, { title: e.target.value })} placeholder="Bezeichnung der Leistung" aria-label={`Bezeichnung Position ${k + 1}`} maxLength={300} />
                    <span className="row" style={{ gap: 0 }}>
                      <button type="button" className="icon-btn" aria-label="Nach oben" disabled={k === 0} onClick={() => move(k, -1)}><ArrowUp size={15} /></button>
                      <button type="button" className="icon-btn" aria-label="Nach unten" disabled={k === items.length - 1} onClick={() => move(k, 1)}><ArrowDown size={15} /></button>
                      <button type="button" className="icon-btn" aria-label={`Position ${k + 1} entfernen`} onClick={() => { setItems((l) => l.filter((x) => x.key !== it.key)); setDirty(true); }}><Trash2 size={15} /></button>
                    </span>
                  </div>
                  {s ? (
                    <div className="inv-stbvv">
                      <div className="muted small">{s.paragraph} · Tabelle {s.table}{s.from != null && s.to != null && s.to > s.from ? ` · Rahmen ${rateTxt(s.from, s.base)} bis ${rateTxt(s.to, s.base)}, Mittelsatz ${rateTxt((s.from + s.to) / 2, s.base)}` : ''}</div>
                      <div className="inv-grid">
                        <label className="field"><span>{s.valueLabel || 'Gegenstandswert'} (€){s.valueMin ? ` – mind. ${eur(s.valueMin * 100)}` : ''}</span>
                          <input value={s.valueStr} inputMode="decimal" onChange={(e) => { const v = numFromInput(e.target.value.replace(/\./g, '')); setStbvv(it.key, { valueStr: e.target.value, value: s.valueMin && v < s.valueMin ? s.valueMin : v }); }} aria-label={`Gegenstandswert Position ${k + 1}`} />
                        </label>
                        <label className="field"><span>Zehntelsatz</span>
                          <select value={s.tenth} onChange={(e) => setStbvv(it.key, { tenth: Number(e.target.value) })} aria-label={`Zehntelsatz Position ${k + 1}`}>{tenthOptions(s.from, s.to, s.tenth).map((x) => <option key={x} value={x}>{rateTxt(x, s.base)}{s.from != null && s.to != null && s.to > s.from && x === (s.from + s.to) / 2 ? ' (Mittelsatz)' : ''}</option>)}</select>
                        </label>
                        <div className="calc-out"><div className="muted small">volle Gebühr (10/10): {eur(full)}</div><strong>{s.override ? '' : eur(dto.unitPriceCents)}</strong><label className="small"><input type="checkbox" checked={s.override} onChange={(e) => { setStbvv(it.key, { override: e.target.checked }); if (e.target.checked) setItem(it.key, { price: inputFromCents(dto.unitPriceCents) }); }} /> Betrag selbst festlegen</label></div>
                        {s.override && <label className="field"><span>Betrag (netto, €)</span><input value={it.price} inputMode="decimal" onChange={(e) => setItem(it.key, { price: e.target.value })} /></label>}
                      </div>
                    </div>
                  ) : null}
                  {!s && (
                    <div className="inv-period">
                      <label className="field"><span>Leistungszeitraum</span>
                        <select value={it.pUnit} onChange={(e) => { const u = e.target.value as EditItem['pUnit']; const now = new Date(); const m0 = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`; const y0 = String(now.getFullYear()); setItem(it.key, { pUnit: u, pFrom: u === 'month' ? (it.pFrom || m0) : u === 'year' ? (it.pFrom || y0) : '', pTo: u === 'month' ? (it.pTo || m0) : u === 'year' ? (it.pTo || y0) : '' }); }} aria-label={`Leistungszeitraum Position ${k + 1}`}>
                          <option value="none">Einmalig (ohne Zeitraum)</option><option value="month">Monate</option><option value="year">Jahre</option>
                        </select>
                      </label>
                      {it.pUnit !== 'none' && <>
                        <label className="field"><span>von</span>{it.pUnit === 'month' ? <input type="month" value={parseMonthInput(it.pFrom) ?? ''} onChange={(e) => setItem(it.key, { pFrom: e.target.value })} min="2000-01" max="2100-12" aria-label={`Zeitraum von Position ${k + 1}`} /> : <input type="number" value={it.pFrom} onChange={(e) => setItem(it.key, { pFrom: e.target.value })} min={2000} max={2100} step={1} aria-label={`Zeitraum von Position ${k + 1}`} />}</label>
                        <label className="field"><span>bis</span>{it.pUnit === 'month' ? <input type="month" value={parseMonthInput(it.pTo) ?? ''} onChange={(e) => setItem(it.key, { pTo: e.target.value })} min="2000-01" max="2100-12" aria-label={`Zeitraum bis Position ${k + 1}`} /> : <input type="number" value={it.pTo} onChange={(e) => setItem(it.key, { pTo: e.target.value })} min={2000} max={2100} step={1} aria-label={`Zeitraum bis Position ${k + 1}`} />}</label>
                        {(() => { const pr = periodOf(it); const bad = periodProblem(it); return bad ? <div className="notice" role="alert" style={{ flex: '1 1 100%' }}>{bad}</div> : pr ? <div className="muted small" style={{ flex: '1 1 100%' }}><strong>{periodLabel(pr)}</strong> → Menge {periodCount(pr)} {periodUnitName(pr)} × Einzelpreis</div> : null; })()}
                      </>}
                    </div>
                  )}
                  <div className="inv-grid">
                    {!s && it.pUnit === 'none' && <>
                      <label className="field"><span>Menge</span><input value={it.qty} inputMode="decimal" onChange={(e) => setItem(it.key, { qty: e.target.value })} aria-label={`Menge Position ${k + 1}`} /></label>
                      <label className="field"><span>Einheit</span><input value={it.unit} onChange={(e) => setItem(it.key, { unit: e.target.value })} maxLength={30} /></label>
                      <label className="field"><span>Einzelpreis netto (€)</span><input value={it.price} inputMode="decimal" onChange={(e) => setItem(it.key, { price: e.target.value })} aria-label={`Einzelpreis Position ${k + 1}`} /></label>
                    </>}
                    {!s && it.pUnit !== 'none' && <label className="field"><span>Preis je {it.pUnit === 'month' ? 'Monat' : 'Jahr'} netto (€)</span><input value={it.price} inputMode="decimal" onChange={(e) => setItem(it.key, { price: e.target.value })} aria-label={`Einzelpreis Position ${k + 1}`} /></label>}
                    <label className="field"><span>Rabatt (%)</span><input value={it.discount} inputMode="decimal" onChange={(e) => setItem(it.key, { discount: e.target.value })} placeholder="0" /></label>
                    {!small && <label className="field"><span>USt. (%)</span><input value={it.tax} inputMode="decimal" onChange={(e) => setItem(it.key, { tax: e.target.value })} /></label>}
                    <div className="calc-out right"><div className="muted small">Netto</div><strong>{eur(itemNet(dto))}</strong></div>
                  </div>
                  <textarea className="inv-desc" rows={2} value={it.description} onChange={(e) => setItem(it.key, { description: e.target.value })} placeholder="Beschreibung (optional)" aria-label={`Beschreibung Position ${k + 1}`} maxLength={3000} />
                </div>
              );
            })}
          </div>
          <div className="row" style={{ flexWrap: 'wrap', marginTop: '0.6rem' }}>
            <button type="button" className="btn primary" onClick={() => setShowCatalog(true)}><Plus size={16} /> Leistung aus Katalog</button>
            <button type="button" className="btn" onClick={addFree}><Plus size={16} /> Freie Position</button>
            <button type="button" className="btn" onClick={addFlat} title="20 % der Gebühren, höchstens 20 € (§ 16 StBVV)">Auslagenpauschale (§ 16)</button>
          </div>

          <div className="inv-totals">
            {tot.discountAmountCents > 0 && <><div><span>Zwischensumme</span><span>{eur(tot.subtotalCents)}</span></div><div><span>Gesamtrabatt{discount.pct ? ` ${fmtNum(discount.pct)} %` : ''}</span><span>−{eur(tot.discountAmountCents)}</span></div></>}
            <div className="inv-discount-edit">
              <span>Gesamtrabatt</span>
              <span className="row" style={{ gap: '0.3rem' }}>
                <input value={f.discVal} inputMode="decimal" onChange={(e) => set('discVal', e.target.value)} aria-label="Gesamtrabatt" placeholder="0" style={{ width: '5.5rem', textAlign: 'right' }} />
                <select value={f.discKind} onChange={(e) => set('discKind', e.target.value as 'pct' | 'amount')} aria-label="Rabattart"><option value="pct">%</option><option value="amount">€</option></select>
              </span>
            </div>
            <div><span>Netto</span><span>{eur(tot.netCents)}</span></div>
            {!small && tot.breakdown.map((t) => <div key={t.rate}><span>USt. {fmtNum(t.rate)} %</span><span>{eur(t.taxCents)}</span></div>)}
            <div className="grand"><span>Rechnungsbetrag</span><span>{eur(tot.grossCents)}</span></div>
          </div>
          <label className="field"><span>Schlusstext</span><textarea rows={4} value={f.outro} onChange={(e) => set('outro', e.target.value)} maxLength={3000} /></label>
          <p className="muted small">Platzhalter in den Texten: {'{Rechnungsnummer}'}, {'{Datum}'}, {'{Fälligkeit}'}, {'{Kunde}'}, {'{Betrag}'}.</p>
        </section>
      )}

      {d.kind === 'storno' && d.cancelsId && <p className="notice">Stornorechnung zu <Link className="link" to={`/rechnungen/${d.cancelsId}`}>Rechnung {d.cancelsNumber}</Link>{d.cancelsDate ? ` vom ${dateDE(d.cancelsDate)}` : ''}. Die Beträge sind negativ; die E-Rechnung (XML) wird als Gutschrift mit Bezug auf die Originalrechnung erzeugt.</p>}
      {d.status === 'cancelled' && d.kind !== 'storno' && d.stornoId && <p className="notice">Diese Rechnung wurde storniert. Stornorechnung: <Link className="link" to={`/rechnungen/${d.stornoId}`}>{d.stornoNumber}</Link></p>}
      <IntegrityPanel id={id} sha={d.pdfSha256} chain={d.pdfChainHash} signedBy={d.pdfSignedBy} archivedAt={d.pdfArchivedAt} />
      <EventsPanel id={id} events={d.events ?? []} onChanged={() => { loaded.current = ''; refresh(); }} />
      {showCatalog && <CatalogDialog onClose={() => setShowCatalog(false)} onPick={addFromService} />}
      {fromClient && <FromClientDialog onClose={() => setFromClient(false)} onPicked={(c) => { setFromClient(false); void qc.invalidateQueries({ queryKey: ['customers'] }); set('customerId', c.id); }} />}
      {newCustomer && <CustomerDialog onClose={() => setNewCustomer(false)} onSaved={(c) => { setNewCustomer(false); void qc.invalidateQueries({ queryKey: ['customers'] }); set('customerId', c.id); }} />}
      {confirm === 'finalize' && <ConfirmDialog title="Rechnung freigeben?" confirmLabel="Freigeben" onCancel={() => setConfirm(null)} onConfirm={() => void finalize()}><p>Die Rechnung bekommt jetzt ihre <strong>fortlaufende Rechnungsnummer</strong> und lässt sich danach nicht mehr ändern (nur noch stornieren). Die Absenderdaten werden festgehalten.</p></ConfirmDialog>}
      {confirm === 'submit' && <NoteDialog title="Zur Freigabe abgeben?" label="Hinweis an die Freigabe" confirmLabel="Abgeben" pending={busy} error={error} hint="Nach der Abgabe kannst du die Rechnung nicht mehr ändern, bis sie freigegeben, zurückgegeben oder von dir zurückgezogen wird." onCancel={() => setConfirm(null)} onConfirm={(t) => void submit(t)} />}
      {confirm === 'return' && <NoteDialog title="Mit Kommentar zurückgeben" label="Was ist zu ändern?" required confirmLabel="Zurückgeben" pending={busy} error={error} onCancel={() => setConfirm(null)} onConfirm={(t) => void giveBack(t)} />}
      {confirm === 'template' && <NoteDialog title="Als Vorlage speichern" label="Name der Vorlage" required confirmLabel="Speichern" error={error} hint="Texte und Positionen dieser Rechnung werden als Vorlage übernommen (ohne Kunde und Datum)." onCancel={() => setConfirm(null)} onConfirm={(t) => void asTemplate(t)} />}
      {confirm === 'send' && <SendDialog id={id} onCancel={() => setConfirm(null)} onSent={() => { setConfirm(null); loaded.current = ''; refresh(); toast('Rechnung versendet.'); }} />}
      {confirm === 'delete' && <ConfirmDialog title="Entwurf löschen?" onCancel={() => setConfirm(null)} onConfirm={() => void remove()}><p>Der Entwurf wird endgültig gelöscht.</p></ConfirmDialog>}
      {confirm === 'cancel' && <NoteDialog title={`Rechnung ${d.number} stornieren?`} label="Grund (erscheint auf der Stornorechnung)" confirmLabel="Stornorechnung erstellen" pending={busy} error={error} hint="Es wird eine Stornorechnung mit eigener Nummer und negativen Beträgen erzeugt (PDF und E-Rechnung). Die Originalrechnung bleibt unverändert erhalten." onCancel={() => setConfirm(null)} onConfirm={(t) => void cancelInvoice(t)} />}
    </div>
  );
}
