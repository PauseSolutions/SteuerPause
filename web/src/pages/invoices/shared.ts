export interface Customer {
  id: string; number: string; name: string; contact: string; street: string; zip: string; city: string; country: string; email: string; phone: string; vatId: string; leitwegId?: string; notes: string; archived: boolean; clientId?: string | null; missing?: string[];
}
export type ServiceKind = 'fixed' | 'hourly' | 'stbvv';
export type Billing = 'once' | 'monthly' | 'yearly';
export const BILLING_LABEL: Record<Billing, string> = { once: 'Einmalig', monthly: 'Je Monat (Leistungszeitraum in Monaten)', yearly: 'Je Jahr' };
/** Leistungszeitraum einer Position: Monate („JJJJ-MM“) oder Jahre („JJJJ“), von–bis einschließlich */
export interface ItemPeriod { unit: 'month' | 'year'; from: string; to: string }
export interface Service {
  id: string; name: string; description: string; area: string; kind: ServiceKind; unit: string; unitPriceCents: number; taxRate: number;
  stbvvTable: 'A' | 'B' | 'C' | null; tenthFrom: number | null; tenthTo: number | null; tenthDefault: number | null; rateBase?: 10 | 20; valueLabel: string; valueMin: number | null; paragraph: string;
  source: 'custom' | 'standard'; standardKey: string | null; active: boolean; billing?: Billing; favorite?: boolean;
}
export interface StandardService {
  key: string; name: string; description: string; area: string; kind: ServiceKind; unit: string; unitPriceCents?: number; stbvvTable?: 'A' | 'B' | 'C';
  tenthFrom?: number; tenthTo?: number; tenthDefault?: number; rateBase?: 10 | 20; valueLabel?: string; valueMin?: number; paragraph: string; imported: boolean;
}
export interface StbvvInfo { table: 'A' | 'B' | 'C'; value: number; tenth: number; base?: 10 | 20; paragraph: string; valueLabel: string }
export interface ItemDto {
  id?: string; serviceId: string | null; title: string; description: string; quantity: number; unit: string; unitPriceCents: number; discountPct: number; taxRate: number; netCents?: number;
  stbvv: StbvvInfo | null; period?: ItemPeriod | null;
}
export interface InvoiceTemplate {
  id: string; name: string; description: string; title: string; intro: string; outro: string; discountPct: number; discountCents: number;
  items: Array<Partial<ItemDto> & { title: string; priceOverride?: boolean }>;
}
export type InvoiceStatus = 'draft' | 'review' | 'open' | 'paid' | 'cancelled';
export interface InvoiceEvent { id: string; kind: string; userName: string; note: string; createdAt: string }
/** Was die angemeldete Person mit dieser Rechnung tun darf (vom Server berechnet) */
export interface InvoiceCan { edit: boolean; delete: boolean; submit: boolean; withdraw: boolean; returnBack: boolean; approve: boolean; approveBlockedByFourEyes: boolean; send: boolean; markPaid: boolean; cancel: boolean; remind?: boolean }
export interface InvoiceDto {
  kind?: 'invoice' | 'storno'; cancelsId?: string | null; cancelsNumber?: string | null; cancelsDate?: string | null; stornoId?: string | null; stornoNumber?: string | null;
  pdfSha256?: string | null; pdfChainHash?: string | null; pdfArchivedAt?: string | null; pdfSignedBy?: string | null;
  id: string; number: string | null; status: InvoiceStatus; customerId: string | null; customer: { name?: string; number?: string };
  issueDate: string; serviceFrom: string | null; serviceTo: string | null; dueDate: string | null; title: string; reference: string; intro: string; outro: string; smallBusiness: boolean;
  createdByName?: string; submittedAt?: string | null; sentAt?: string | null; sentTo?: string; returned?: boolean; events?: InvoiceEvent[]; can?: InvoiceCan;
  xmlAvailable?: boolean; xrechnungAvailable?: boolean; /** 'print' = Kunde ohne E-Mail: Papierrechnung (keine E-Rechnung) */ delivery?: 'email' | 'print';
  discountPct?: number; discountCents?: number; discountAmountCents?: number; subtotalCents?: number;
  netCents: number; taxCents: number; grossCents: number; taxBreakdown: { rate: number; netCents: number; taxCents: number }[]; paidAt: string | null; items: ItemDto[]; updatedAt?: string; updatedAtKey?: string;
}
export interface InvoiceRow { kind?: 'invoice' | 'storno'; createdByName?: string; returned?: boolean; sentAt?: string | null; submittedAt?: string | null; id: string; number: string | null; status: InvoiceStatus; customerName: string; customerId: string | null; issueDate: string; dueDate: string | null; grossCents: number; netCents: number; paidAt: string | null; overdue: boolean; reference: string }
export interface Summary { reviewCount?: number; draftCount: number; openCount: number; openCents: number; overdueCount: number; overdueCents: number; yearNetCents: number; yearGrossCents: number; paidYearCents: number }
export interface FeeStep { ueber: number | null; bis: number | null; je: number; gebuehr: number }
export interface Tables { source: { quelle: string; fassung: string; abgerufen: string }; names: Record<string, string>; tables: Record<'A' | 'B' | 'C', { rows: [number, number][]; steps: FeeStep[] }> }

export const eur = (cents: number) => (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
export const inputFromCents = (c: number) => (c / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** „1.234,56“ oder „1234.56“ → Cent */
export function centsFromInput(s: string): number {
  const t = s.trim().replace(/\s|€/g, '');
  const n = /,/.test(t) ? Number(t.replace(/\./g, '').replace(',', '.')) : Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
export const numFromInput = (s: string, def = 0) => { const n = Number(s.trim().replace(',', '.')); return Number.isFinite(n) ? n : def; };
export const fmtNum = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 3 });

/** Gleiche Berechnung wie am Server (nur zur Live-Anzeige; verbindlich ist der Server) */
export function fullFeeCents(t: Tables['tables']['A'], value: number): number {
  const v = Math.max(0, value);
  for (const [limit, fee] of t.rows) if (v <= limit) return Math.round(fee * 100);
  const [lastLimit, lastFee] = t.rows[t.rows.length - 1]!;
  let fee = lastFee;
  for (const s of t.steps) {
    const start = s.ueber ?? lastLimit; const end = s.bis ?? Infinity;
    if (v > start) fee += Math.ceil((Math.min(v, end) - start) / s.je - 1e-9) * s.gebuehr;
  }
  return Math.round(fee * 100);
}
export const feeCents = (t: Tables['tables']['A'], value: number, tenth: number) => Math.round((fullFeeCents(t, value) * tenth) / 10);
export const itemNet = (i: { quantity: number; unitPriceCents: number; discountPct: number }) => Math.round(i.quantity * i.unitPriceCents * (1 - (i.discountPct || 0) / 100));
export function totals(items: { quantity: number; unitPriceCents: number; discountPct: number; taxRate: number }[], small: boolean, discount?: { pct: number; cents: number }) {
  const by = new Map<number, number>();
  for (const i of items) { const r = small ? 0 : i.taxRate; by.set(r, (by.get(r) ?? 0) + itemNet(i)); }
  const rates = [...by.entries()].sort((a, b) => b[0] - a[0]);
  const subtotalCents = rates.reduce((s, [, n]) => s + n, 0);
  const discountAmountCents = Math.max(0, Math.min(subtotalCents, discount?.pct ? Math.round((subtotalCents * discount.pct) / 100) : (discount?.cents ?? 0)));
  let left = discountAmountCents;
  const breakdown = rates.map(([rate, gross], k) => {
    const share = k === rates.length - 1 ? left : Math.min(left, Math.round((discountAmountCents * gross) / (subtotalCents || 1)));
    left -= share;
    const net = gross - share;
    return { rate, netCents: net, taxCents: Math.round((net * rate) / 100) };
  });
  const net = breakdown.reduce((s, l) => s + l.netCents, 0); const tax = breakdown.reduce((s, l) => s + l.taxCents, 0);
  return { subtotalCents, discountAmountCents, netCents: net, taxCents: tax, grossCents: net + tax, breakdown };
}
/**
 * Zwei getrennte Blickwinkel auf eine Rechnung:
 *  – Bearbeitung (intern): Entwurf → Zur Freigabe → Freigegeben → Versendet
 *  – Zahlung (Kundenseite): Offen / Überfällig / Bezahlt (erst ab der Freigabe)
 */
export type StageKey = 'draft' | 'review' | 'approved';
export type PayKey = 'none' | 'open' | 'overdue' | 'paid' | 'cancelled';
export const STAGE_LABEL: Record<StageKey, string> = { draft: 'Entwurf', review: 'Zur Freigabe', approved: 'Freigegeben' };
export function stageOf(r: { status: InvoiceStatus }): { key: StageKey; label: string; step: 1 | 2 | 3 } {
  const key: StageKey = r.status === 'draft' ? 'draft' : r.status === 'review' ? 'review' : 'approved';
  return { key, label: STAGE_LABEL[key], step: key === 'draft' ? 1 : key === 'review' ? 2 : 3 };
}
const deShort = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
export function payOf(r: { status: InvoiceStatus; kind?: 'invoice' | 'storno'; dueDate: string | null; paidAt: string | null }, today = new Date().toISOString().slice(0, 10)): { key: PayKey; label: string; detail: string } {
  if (r.kind === 'storno') return { key: 'cancelled', label: 'Storniert', detail: 'Stornorechnung' };
  if (r.status === 'draft' || r.status === 'review') return { key: 'none', label: '–', detail: '' };
  if (r.status === 'cancelled') return { key: 'cancelled', label: 'Storniert', detail: '' };
  if (r.status === 'paid') return { key: 'paid', label: 'Bezahlt', detail: r.paidAt ? `am ${deShort(r.paidAt)}` : '' };
  if (r.dueDate && r.dueDate < today) {
    const days = Math.max(1, Math.round((Date.parse(today) - Date.parse(r.dueDate)) / 86_400_000));
    return { key: 'overdue', label: 'Überfällig', detail: `seit ${days} ${days === 1 ? 'Tag' : 'Tagen'}` };
  }
  return { key: 'open', label: 'Offen', detail: r.dueDate ? `fällig ${deShort(r.dueDate)}` : '' };
}
export const statusLabel: Record<InvoiceStatus | 'overdue', string> = { draft: 'Entwurf', review: 'Zur Freigabe', open: 'Offen', paid: 'Bezahlt', cancelled: 'Storniert', overdue: 'Überfällig' };
/** Zehntel-Auswahl innerhalb des Gebührenrahmens in halben Schritten (z. B. 1; 1,5; 2 … 6) */
export function tenthOptions(from: number | null, to: number | null, current: number): number[] {
  const a = from ?? 1, b = to ?? 10; const out: number[] = [];
  for (let x = a; x <= b + 1e-9; x += 0.5) out.push(Math.round(x * 100) / 100);
  if (!out.includes(current)) out.push(current);
  return out.sort((x, y) => x - y);
}

/** Gebührensatz als Bruch wie in der Verordnung: gespeichert in Zehnteln, angezeigt als /10 oder /20 (z. B. 3,25 Zehntel = 6,5/20) */
export const rateTxt = (tenth: number, base: 10 | 20 = 10) => `${fmtNum(Math.round(tenth * base / 10 * 100) / 100)}/${base}`;

/** Monatseingabe „4/27“, „04/2027“, „4.27“, „4-2027“ oder „2027-04“ → „2027-04“ (sonst null) */
export function parseMonthInput(s: string): string | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{1,2})$/.exec(t); let mo: number, yr: number;
  if (m) { yr = Number(m[1]); mo = Number(m[2]); } else {
    m = /^(\d{1,2})\s*[/.\-]\s*(\d{2}|\d{4})$/.exec(t);
    if (!m) return null;
    mo = Number(m[1]); yr = m[2]!.length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
  }
  return mo >= 1 && mo <= 12 && yr >= 1990 && yr <= 2100 ? `${yr}-${String(mo).padStart(2, '0')}` : null;
}
/** Jahreseingabe „27“ oder „2027“ → „2027“ */
export function parseYearInput(s: string): string | null {
  const t = s.trim();
  if (!/^(\d{2}|\d{4})$/.test(t)) return null;
  const y = t.length === 2 ? 2000 + Number(t) : Number(t);
  return y >= 1990 && y <= 2100 ? String(y) : null;
}
const pIdx = (p: ItemPeriod, v: string) => (p.unit === 'month' ? Number(v.slice(0, 4)) * 12 + Number(v.slice(5, 7)) - 1 : Number(v));
export const periodCount = (p: ItemPeriod) => Math.max(0, pIdx(p, p.to) - pIdx(p, p.from) + 1);
export const periodUnitName = (p: ItemPeriod, n = periodCount(p)) => (p.unit === 'month' ? (n === 1 ? 'Monat' : 'Monate') : n === 1 ? 'Jahr' : 'Jahre');
export const periodShow = (p: ItemPeriod, v: string) => (p.unit === 'month' ? `${v.slice(5, 7)}/${v.slice(0, 4)}` : v);
/** „Monat 11/2026“ · „Zeitraum 04/2027 – 06/2027 (3 Monate)“ · „Jahr 2026“ – wie auf der Rechnung */
export function periodLabel(p: ItemPeriod): string {
  const n = periodCount(p);
  if (n <= 1) return `${p.unit === 'month' ? 'Monat' : 'Jahr'} ${periodShow(p, p.from)}`;
  return `Zeitraum ${periodShow(p, p.from)} – ${periodShow(p, p.to)} (${n} ${periodUnitName(p, n)})`;
}

/** Suchtext normalisieren: „§ 34 Abs. 3“, „34 Absatz 3“, „§34 abs 3“ und „34.3“ werden gleich behandelt */
export function normSearch(t: string): string {
  return ` ${t.toLowerCase()
    .replace(/§+/g, ' ').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/\b(absatz|abs)\b\.?/g, ' abs ').replace(/\b(nummer|nr)\b\.?/g, ' nr ').replace(/\b(satz|s)\b\.?(?=\s*\d)/g, ' satz ')
    .replace(/(\d)\s*([a-z])\b/g, '$1$2')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ')} `;
}
/** Passt die Leistung zur Suche? Mit Zahlen wird die Fundstelle als zusammenhängende Folge gesucht („34 abs 3“), sonst müssen alle Wörter (als Wortanfang) vorkommen. */
export function matchesSearch(fields: { name: string; paragraph: string; area: string; description?: string }, q: string): boolean {
  const nq = normSearch(q).trim();
  if (!nq) return true;
  const para = normSearch(fields.paragraph), all = normSearch(`${fields.name} ${fields.area} ${fields.description ?? ''}`) + para;
  const last = nq.split(' ').pop()!;
  const phrase = (hay: string) => hay.includes(` ${nq} `) || (!/^\d+[a-z]?$/.test(last) && hay.includes(` ${nq}`));
  if (/\d/.test(nq)) return phrase(para) || phrase(all);
  return nq.split(' ').every((w) => all.includes(` ${w}`));
}
