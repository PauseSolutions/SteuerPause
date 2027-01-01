import { rateText } from './stbvvRate.js';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { InvoiceDesign, InvoiceSettings } from './invoiceSettings.js';

import { periodLabel, type ItemPeriod } from './invoicePeriod.js';

export interface PdfCustomer { number?: string; name: string; contact?: string; street?: string; zip?: string; city?: string; country?: string; vatId?: string }
export interface PdfItem {
  title: string; description: string; quantity: number; unit: string; unitPriceCents: number; discountPct: number; taxRate: number; netCents: number;
  stbvv?: { table: string; value: number; tenth: number; base?: 10 | 20; paragraph?: string; valueLabel?: string } | null;
  period?: ItemPeriod | null;
}
export interface PdfInvoice {
  number: string | null; status: string; title: string; reference: string; intro: string; outro: string;
  issueDate: string; serviceFrom: string | null; serviceTo: string | null; dueDate: string | null; smallBusiness: boolean;
  /** Stornorechnung: bezieht sich auf diese Rechnung */
  storno?: { number: string; date: string; sha?: string | null } | null;
  /** Mahnung zu einer Rechnung (keine Rechnung: ohne Rechnungsnummer und ohne Umsatzsteuer-Ausweis) */
  reminder?: { number: string; date: string; sha?: string | null } | null;
  customer: PdfCustomer; items: PdfItem[];
  totals: { subtotalCents?: number; discountAmountCents?: number; discountPct?: number; netCents: number; taxCents: number; grossCents: number; breakdown: { rate: number; netCents: number; taxCents: number }[] };
}

const MM = 2.83465;
const eur = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`.replace(/ /g, ' ');
const num = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 3 });
export const dateDE = (iso: string | null) => (iso ? iso.split('-').reverse().join('.') : '');
/** Eingebettete Schriften (metrisch kompatibel zu Helvetica/Times/Courier) – Voraussetzung für PDF/A */
const FONT_FILES: Record<string, [string, string]> = {
  Helvetica: ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf'],
  'Times-Roman': ['LiberationSerif-Regular.ttf', 'LiberationSerif-Bold.ttf'],
  Courier: ['LiberationMono-Regular.ttf', 'LiberationMono-Bold.ttf'],
};
const fontPath = (file: string) => fileURLToPath(new URL(`../../assets/fonts/${file}`, import.meta.url));

/** Factur-X/ZUGFeRD-Erweiterung der XMP-Metadaten (PDF/A-3) */
const FACTURX_XMP = `
<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
  <pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource">
    <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
    <pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>
    <pdfaSchema:prefix>fx</pdfaSchema:prefix>
    <pdfaSchema:property><rdf:Seq>
      <rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentFileName</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>name of the embedded XML invoice file</pdfaProperty:description></rdf:li>
      <rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentType</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>INVOICE</pdfaProperty:description></rdf:li>
      <rdf:li rdf:parseType="Resource"><pdfaProperty:name>Version</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The actual version of the Factur-X XML schema</pdfaProperty:description></rdf:li>
      <rdf:li rdf:parseType="Resource"><pdfaProperty:name>ConformanceLevel</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The conformance level of the embedded Factur-X data</pdfaProperty:description></rdf:li>
    </rdf:Seq></pdfaSchema:property>
  </rdf:li></rdf:Bag></pdfaExtension:schemas>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">
  <fx:DocumentType>INVOICE</fx:DocumentType>
  <fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>
  <fx:Version>1.0</fx:Version>
  <fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>
</rdf:Description>`;

/** Platzhalter in Texten ersetzen */
export function fillText(t: string, inv: PdfInvoice): string {
  return t
    .replace(/\{Rechnungsnummer\}/g, inv.number ?? '(Entwurf)')
    .replace(/\{Datum\}/g, dateDE(inv.issueDate))
    .replace(/\{Fälligkeit\}/g, dateDE(inv.dueDate))
    .replace(/\{Kunde\}/g, inv.customer.name)
    .replace(/\{Betrag\}/g, eur(inv.totals.grossCents));
}

export function footerColumnsForTest(s: InvoiceSettings): string[] { return footerColumns(s); }
function footerColumns(s: InvoiceSettings): string[] {
  const c = s.company, b = s.bank;
  const reg = [c.registerCourt, c.registerNumber].filter(Boolean).join(', ') || c.register;
  const vars: Record<string, string> = { Handelsregister: reg, HRB: c.registerNumber, Registergericht: c.registerCourt, Firma: c.name, Strasse: c.street, PLZ: c.zip, Ort: c.city, IBAN: b.iban, BIC: b.bic, Bank: b.bankName, 'USt-IdNr': c.vatId, Steuernummer: c.taxNumber, Telefon: c.phone, 'E-Mail': c.email, Web: c.website };
  const fill = (t: string) => t.replace(/\{([^}]+)\}/g, (_, k: string) => vars[k] ?? '');
  if (!s.design.footerAuto && s.design.footerTexts.length) {
    const cols = s.design.footerTexts.map(fill);
    // Registergericht/HRB sind Pflichtangaben: fehlen sie im eigenen Fußzeilentext, kommen sie unter die Spalte mit der USt-IdNr. (sonst in die letzte)
    const mentioned = cols.some((t) => (c.registerNumber && t.includes(c.registerNumber)) || (c.registerCourt && t.includes(c.registerCourt)) || (!c.registerNumber && !c.registerCourt && c.register && t.includes(c.register)));
    if (reg && !mentioned) {
      const k = Math.max(0, cols.findIndex((t) => /USt|Steuer/i.test(t)));
      cols[k] = `${cols[k] ?? ''}${cols[k] ? '\n' : ''}${reg}`;
    }
    return cols;
  }
  const l = (label: string, v: string) => (v ? `${label} ${v}` : '');
  const join = (...a: string[]) => a.filter(Boolean).join('\n');
  return [
    join(c.name + (c.legalForm ? ` ${c.legalForm}` : ''), c.street, [c.zip, c.city].filter(Boolean).join(' ')),
    join(l('Tel.', c.phone), l('E-Mail:', c.email), c.website),
    join(l('USt-IdNr.:', c.vatId), l('Steuer-Nr.:', c.taxNumber), c.managingDirector ? `Geschäftsführung: ${c.managingDirector}` : '', reg),
    join(b.bankName, l('IBAN:', b.iban.replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim()), l('BIC:', b.bic)),
  ].filter(Boolean).slice(0, 4);
}

/** Rechnung als PDF (A4) mit Briefkopf, Positionstabelle, Summen und Fußzeile gemäß Design */
/** `einvoiceXml`: ZUGFeRD-/Factur-X-Datei (EN 16931) → PDF/A-3 mit eingebettetem factur-x.xml */
export function renderInvoicePdf(settings: InvoiceSettings, inv: PdfInvoice, designOverride?: InvoiceDesign, einvoiceXml?: string): Promise<Buffer> {
  const d = designOverride ?? settings.design;
  const m = d.marginsMm;
  const doc = new PDFDocument({ size: 'A4', bufferPages: true, ...(einvoiceXml ? { pdfVersion: '1.7', subset: 'PDF/A-3b' } : {}), margins: { top: m.top * MM, bottom: m.bottom * MM, left: m.left * MM, right: m.right * MM }, info: { Title: `${inv.title} ${inv.number ?? ''}`.trim(), Author: settings.company.name } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });

  const [fReg, fBold] = FONT_FILES[d.font] ?? FONT_FILES.Helvetica!;
  doc.registerFont('Reg', fontPath(fReg));
  doc.registerFont('Bold', fontPath(fBold));
  const F = 'Reg', FB = 'Bold', fs = d.fontSize, accent = d.accent;
  const L = m.left * MM, R = doc.page.width - m.right * MM, W = R - L;
  const bottomLimit = () => doc.page.height - m.bottom * MM;
  const c = settings.company;
  const dark = '#1b1415', gray = '#6b6163';

  /* ---- Briefkopf ---- */
  if (d.headerBand) { doc.rect(0, 0, doc.page.width, 8).fill(accent); }
  let headerBottom = m.top * MM;
  const logoW = d.logoWidthMm * MM;
  if (d.logo) {
    try {
      const buf = Buffer.from(d.logo.split(',')[1]!, 'base64');
      const x = d.logoAlign === 'right' ? R - logoW : d.logoAlign === 'center' ? L + (W - logoW) / 2 : L;
      doc.image(buf, x, m.top * MM, { fit: [logoW, 28 * MM], align: d.logoAlign === 'left' ? undefined : d.logoAlign });
      headerBottom = m.top * MM + 28 * MM;
    } catch { /* ungültiges Logo ignorieren */ }
  }
  if (d.showHeaderText) {
    const lines = [c.name + (c.legalForm ? ` ${c.legalForm}` : ''), c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean);
    const centered = !!d.logo && d.logoAlign === 'center'; // Logo in der Mitte: Firmenangaben darunter, mittig
    const tw = centered ? W : W - (d.logo ? logoW + 10 * MM : 0);
    const tx = d.logo && d.logoAlign === 'left' ? L + logoW + 10 * MM : L;
    const talign = centered ? 'center' : 'left';
    let ty = centered ? headerBottom + 2 * MM : m.top * MM;
    if (lines[0]) { doc.font(FB).fontSize(fs + 4).fillColor(accent).text(lines[0], tx, ty, { width: tw, align: talign }); ty = doc.y + 2; }
    doc.font(F).fontSize(fs - 1).fillColor(gray);
    for (const l of lines.slice(1)) { doc.text(l, tx, ty, { width: tw, align: talign }); ty = doc.y; }
    headerBottom = Math.max(headerBottom, ty);
  }

  /* ---- Absenderzeile, Anschrift, Infoblock ---- */
  const addrY = Math.max(50 * MM, headerBottom + 8 * MM);
  if (d.showSenderLine) {
    const sender = [c.name + (c.legalForm ? ` ${c.legalForm}` : ''), c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
    doc.font(F).fontSize(7).fillColor(gray).text(sender, L, addrY - 5 * MM, { width: 85 * MM, lineBreak: false, underline: true });
  }
  const cu = inv.customer;
  const addr = [cu.name, cu.contact ? `z. Hd. ${cu.contact}` : '', cu.street, [cu.zip, cu.city].filter(Boolean).join(' '), cu.country && cu.country !== 'Deutschland' ? cu.country : ''].filter((x): x is string => !!x);
  doc.font(F).fontSize(fs).fillColor(dark);
  let ay = addrY;
  addr.forEach((l, i) => { doc.font(i === 0 ? FB : F).text(l, L, ay, { width: 85 * MM }); ay = doc.y; });

  const infoRows: [string, string][] = [
    ...(inv.reminder ? [['Datum', dateDE(inv.issueDate)], ['Zu Rechnung', `${inv.reminder.number} vom ${dateDE(inv.reminder.date)}`]] as [string, string][] : [['Rechnungsnummer', inv.number ?? 'Entwurf'], ['Rechnungsdatum', dateDE(inv.issueDate)]] as [string, string][]),
    ...(cu.number ? [['Kundennummer', cu.number] as [string, string]] : []),
    ...(inv.serviceFrom ? [['Leistungszeitraum', inv.serviceTo && inv.serviceTo !== inv.serviceFrom ? `${dateDE(inv.serviceFrom)} – ${dateDE(inv.serviceTo)}` : dateDE(inv.serviceFrom)] as [string, string]] : []),
    ...(inv.storno ? [['Storno zu Rechnung', `${inv.storno.number} vom ${dateDE(inv.storno.date)}`] as [string, string]] : []),
    ...(inv.reference ? [['Ihr Zeichen', inv.reference] as [string, string]] : []),
    ...(inv.dueDate ? [['Zahlbar bis', dateDE(inv.dueDate)] as [string, string]] : []),
  ];
  const ix = L + 108 * MM, iw = R - ix;
  let iy = addrY - 2 * MM;
  for (const [k, v] of infoRows) {
    doc.font(F).fontSize(fs - 1).fillColor(gray).text(k, ix, iy, { width: iw * 0.5 });
    doc.font(FB).fontSize(fs - 1).fillColor(dark).text(v, ix + iw * 0.45, iy, { width: iw * 0.55, align: 'right' });
    iy = Math.max(doc.y, iy + 12) + 1;
  }

  /* ---- Titel und Einleitung ---- */
  doc.y = Math.max(ay, iy) + 12 * MM;
  doc.font(FB).fontSize(d.titleSize).fillColor(accent).text(`${inv.title}${inv.number ? ` ${inv.number}` : ''}`, L, doc.y, { width: W });
  doc.moveDown(0.6);
  if (inv.intro.trim()) { doc.font(F).fontSize(fs).fillColor(dark).text(fillText(inv.intro, inv), L, doc.y, { width: W }); doc.moveDown(0.8); }

  /* ---- Positionstabelle ---- */
  const cw = { pos: 0.06, desc: 0.42, qty: 0.12, price: 0.15, tax: 0.09, amt: 0.16 };
  const cx = { pos: L, desc: L + W * cw.pos, qty: L + W * (cw.pos + cw.desc), price: L + W * (cw.pos + cw.desc + cw.qty), tax: L + W * (cw.pos + cw.desc + cw.qty + cw.price), amt: L + W * (cw.pos + cw.desc + cw.qty + cw.price + cw.tax) };
  const colW = (k: keyof typeof cw) => W * cw[k] - 4;
  const header = () => {
    const y = doc.y;
    doc.font(FB).fontSize(fs - 1).fillColor(accent);
    doc.text('Pos.', cx.pos, y, { width: colW('pos') });
    doc.text('Beschreibung', cx.desc, y, { width: colW('desc') });
    doc.text('Menge', cx.qty, y, { width: colW('qty'), align: 'right' });
    doc.text('Einzelpreis', cx.price, y, { width: colW('price'), align: 'right' });
    if (!inv.smallBusiness) doc.text('USt.', cx.tax, y, { width: colW('tax'), align: 'right' });
    doc.text('Betrag', cx.amt, y, { width: colW('amt'), align: 'right' });
    const ly = doc.y + 3;
    doc.moveTo(L, ly).lineTo(R, ly).lineWidth(1).strokeColor(accent).stroke();
    doc.y = ly + 5;
  };
  header();
  inv.items.forEach((it, idx) => {
    const sub = [it.period ? periodLabel(it.period) : '', it.description.trim(), it.stbvv ? [it.stbvv.paragraph, `Tabelle ${it.stbvv.table}`, rateText(it.stbvv.tenth, it.stbvv.base), `${it.stbvv.valueLabel || 'Gegenstandswert'} ${eur(Math.round(it.stbvv.value * 100))}`].filter(Boolean).join(' · ') : ''].filter(Boolean).join('\n');
    doc.font(FB).fontSize(fs);
    const h1 = doc.heightOfString(it.title, { width: colW('desc') });
    doc.font(F).fontSize(fs - 1);
    const h2 = sub ? doc.heightOfString(sub, { width: colW('desc') }) + 1 : 0;
    const h = Math.max(h1 + h2, 12) + 8;
    if (doc.y + h > bottomLimit()) { doc.addPage(); doc.y = m.top * MM; header(); }
    const y = doc.y;
    if (d.tableStyle === 'zebra' && idx % 2 === 0) doc.rect(L, y - 2, W, h).fill('#f4f1f0');
    doc.fillColor(dark).font(F).fontSize(fs).text(String(idx + 1), cx.pos, y, { width: colW('pos') });
    doc.font(FB).text(it.title, cx.desc, y, { width: colW('desc') });
    if (sub) doc.font(F).fontSize(fs - 1).fillColor(gray).text(sub, cx.desc, y + h1, { width: colW('desc') });
    doc.font(F).fontSize(fs).fillColor(dark);
    doc.text(`${num(it.quantity)} ${it.unit}`, cx.qty, y, { width: colW('qty'), align: 'right' });
    doc.text(eur(it.unitPriceCents) + (it.discountPct ? `\n-${num(it.discountPct)} %` : ''), cx.price, y, { width: colW('price'), align: 'right' });
    if (!inv.smallBusiness) doc.text(`${num(it.taxRate)} %`, cx.tax, y, { width: colW('tax'), align: 'right' });
    doc.font(FB).text(eur(it.netCents), cx.amt, y, { width: colW('amt'), align: 'right' });
    doc.y = y + h;
    if (d.tableStyle === 'lines') doc.moveTo(L, doc.y - 3).lineTo(R, doc.y - 3).lineWidth(0.4).strokeColor('#d8d2d0').stroke();
  });

  /* ---- Summen ---- */
  if (doc.y + 70 > bottomLimit()) { doc.addPage(); doc.y = m.top * MM; }
  doc.moveDown(0.6);
  const tx = L + W * 0.55, tw = R - tx;
  const row = (label: string, value: string, strong = false) => {
    const y = doc.y;
    doc.font(strong ? FB : F).fontSize(strong ? fs + 1 : fs).fillColor(dark).text(label, tx, y, { width: tw * 0.6 });
    doc.font(strong ? FB : F).text(value, tx + tw * 0.5, y, { width: tw * 0.5, align: 'right' });
    doc.y = y + (strong ? fs + 6 : fs + 4);
  };
  if ((inv.totals.discountAmountCents ?? 0) !== 0) {
    row('Zwischensumme', eur(inv.totals.subtotalCents ?? inv.totals.netCents + inv.totals.discountAmountCents!));
    row(inv.totals.discountPct ? `Gesamtrabatt ${num(inv.totals.discountPct)} %` : 'Gesamtrabatt', eur(-inv.totals.discountAmountCents!));
  }
  row(inv.storno ? (inv.smallBusiness ? 'Gutschriftbetrag' : 'Nettobetrag') : inv.reminder ? 'Zu zahlen' : inv.smallBusiness ? 'Rechnungsbetrag' : 'Nettobetrag', eur(inv.totals.netCents), inv.smallBusiness);
  if (!inv.smallBusiness) {
    for (const t of inv.totals.breakdown) row(`zzgl. ${num(t.rate)} % USt. auf ${eur(t.netCents)}`, eur(t.taxCents));
    doc.moveTo(tx, doc.y).lineTo(R, doc.y).lineWidth(1).strokeColor(accent).stroke(); doc.y += 4;
    row(inv.storno ? 'Gutschriftbetrag' : 'Rechnungsbetrag', eur(inv.totals.grossCents), true);
  }
  doc.moveDown(0.8);
  if (inv.smallBusiness && !inv.reminder) doc.font(F).fontSize(fs - 1).fillColor(gray).text('Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.', L, doc.y, { width: W });

  /* ---- Schlusstext ---- */
  if (inv.outro.trim()) {
    doc.moveDown(0.8);
    const t = fillText(inv.outro, inv);
    doc.font(F).fontSize(fs);
    if (doc.y + doc.heightOfString(t, { width: W }) > bottomLimit()) { doc.addPage(); doc.y = m.top * MM; }
    doc.fillColor(dark).text(t, L, doc.y, { width: W });
  }
  /* Prüfsumme des Bezugsdokuments (die eigene Prüfsumme kann ein PDF nicht enthalten; sie steht in der Dokumentenablage) */
  const refSha = inv.storno?.sha ?? inv.reminder?.sha;
  if (refSha) {
    doc.moveDown(1.2);
    if (doc.y + 30 > bottomLimit()) { doc.addPage(); doc.y = m.top * MM; }
    doc.font(F).fontSize(7).fillColor(gray).text(`Prüfsumme (SHA-256) der Rechnung ${(inv.storno ?? inv.reminder)!.number}:`, L, doc.y, { width: W });
    doc.font('Courier').fontSize(7).text(refSha, L, doc.y, { width: W });
  }

  /* ---- Fußzeile, Seitenzahlen, Entwurfs-Wasserzeichen auf jeder Seite ---- */
  const cols = footerColumns(settings);
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    const margins = doc.page.margins; const oldBottom = margins.bottom; margins.bottom = 0;
    const fy = doc.page.height - (m.bottom - 4) * MM;
    doc.moveTo(L, fy - 4).lineTo(R, fy - 4).lineWidth(0.6).strokeColor(accent).stroke();
    const gap = 10;
    const weights = cols.length === 4 ? [1, 1.05, 1.15, 1.35] : cols.map(() => 1);
    const sum = weights.reduce((a, b) => a + b, 0), usable = W - gap * (cols.length - 1);
    doc.font(F).fontSize(7).fillColor(gray);
    let fx = L;
    cols.forEach((t, k) => { const w = (usable * weights[k]!) / sum; doc.text(t, fx, fy, { width: w, lineGap: 1.5 }); fx += w + gap; });
    if (d.showPageNumbers) doc.fontSize(7).fillColor(gray).text(`Seite ${i + 1} von ${range.count}`, L, doc.page.height - 6 * MM, { width: W, align: 'right' });
    if (inv.status === 'draft' && d.draftWatermark) {
      doc.save(); doc.rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
      doc.font(FB).fontSize(90).fillColor('#000000').opacity(0.06).text('ENTWURF', 0, doc.page.height / 2 - 45, { width: doc.page.width, align: 'center', lineBreak: false });
      doc.opacity(1); doc.restore();
    }
    margins.bottom = oldBottom;
  }
  if (einvoiceXml) {
    doc.appendXML(FACTURX_XMP);
    (doc as unknown as { file: (src: Buffer, o: Record<string, unknown>) => void }).file(Buffer.from(einvoiceXml, 'utf8'), { name: 'factur-x.xml', type: 'text/xml', description: 'Factur-X/ZUGFeRD-Rechnungsdaten (EN 16931)', relationship: 'Alternative', creationDate: new Date(`${inv.issueDate}T00:00:00Z`), modifiedDate: new Date(`${inv.issueDate}T00:00:00Z`) });
  }
  doc.end();
  return done;
}
