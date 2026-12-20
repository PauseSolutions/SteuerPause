import { describe, expect, it } from 'vitest';
import { STANDARD_SERVICES } from '../src/data/standard-services.js';
import { buildEInvoiceXml } from '../src/lib/invoiceXml.js';
import { invoiceTotals, itemNetCents } from '../src/lib/invoiceCalc.js';
import { settingsSchema } from '../src/lib/invoiceSettings.js';
import { rateText } from '../src/lib/stbvvRate.js';

describe('Gebührenrahmen als Bruch laut Verordnung', () => {
  it('Zehntel und Zwanzigstel', () => {
    expect(rateText(3, 10)).toBe('3/10');
    expect(rateText(3.25, 20)).toBe('6,5/20'); // Mittelsatz § 27 StBVV: (1/20 + 12/20) / 2
    expect(rateText(0.5, 20)).toBe('1/20');
    expect(rateText(6, 20)).toBe('12/20');
  });
  it('§ 27 Abs. 1 StBVV ist als 1/20 bis 12/20 hinterlegt (gespeichert in Zehnteln)', () => {
    const s = STANDARD_SERVICES.find((x) => x.key === '27-1')!;
    expect(s.rateBase).toBe(20);
    expect(rateText(s.tenthFrom!, s.rateBase)).toBe('1/20');
    expect(rateText(s.tenthTo!, s.rateBase)).toBe('12/20');
  });
  it('alle Leistungen mit Zwanzigstel-Rahmen laut Gesetz', () => {
    const keys = STANDARD_SERVICES.filter((x) => x.rateBase === 20).map((x) => x.key).sort();
    expect(keys).toEqual(['24-10', '24-11', '24-11a', '24-14', '24-15', '24-a4', '27-1', '33-4']);
  });
  it('E-Rechnung (ZUGFeRD und XRechnung): der Satz steht mit dem Nenner der Verordnung in der Positionsbeschreibung (BT-154)', () => {
    const settings = settingsSchema.parse({ company: { name: 'Steuer-Pause', legalForm: 'GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna Beispiel', email: 'rechnung@steuer-pause.example', phone: '030 123456' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' } });
    const raw = [
      { title: 'Überschussrechnung', description: '', quantity: 1, unit: 'Stk.', unitPriceCents: 50000, discountPct: 0, taxRate: 19, stbvv: { table: 'A', value: 20000, tenth: 3.25, base: 20 as const, paragraph: '§ 27 Abs. 1 StBVV' } },
      { title: 'Einkommensteuererklärung', description: '', quantity: 1, unit: 'Stk.', unitPriceCents: 39120, discountPct: 0, taxRate: 19, stbvv: { table: 'A', value: 50000, tenth: 3, paragraph: '§ 24 Abs. 1 Nr. 1 StBVV' } },
    ];
    const items = raw.map((i) => ({ ...i, netCents: itemNetCents(i) }));
    const t = invoiceTotals(items, false, { pct: 0, cents: 0 });
    const inv = { number: 'RE-2026-0002', status: 'open', title: 'Rechnung', reference: '', intro: '', outro: '', issueDate: '2026-12-15', serviceFrom: '2026-11-01', serviceTo: '2026-11-30', dueDate: '2026-12-29', smallBusiness: false,
      customer: { number: 'K-1', name: 'Müller GmbH', street: 'Hauptstr. 5', zip: '50667', city: 'Köln', country: 'Deutschland' }, items,
      totals: { subtotalCents: t.subtotalCents, discountAmountCents: t.discountAmountCents, discountPct: 0, netCents: t.netCents, taxCents: t.taxCents, grossCents: t.grossCents, breakdown: t.breakdown } };
    for (const profile of ['zugferd', 'xrechnung'] as const) {
      const xml = buildEInvoiceXml({ settings, invoice: inv as never, customerExtra: { email: 'a@b.example' } }, profile);
      expect(xml).toContain('§ 27 Abs. 1 StBVV · Tabelle A · 6,5/20 · Gegenstandswert');
      expect(xml).toContain('§ 24 Abs. 1 Nr. 1 StBVV · Tabelle A · 3/10 · Gegenstandswert');
      expect(xml).not.toContain('3,25/10');
    }
  });
});

describe('Gebührenrahmen aus dem Gesetzes-XML', () => {
  it('stimmt für alle StBVV-Standardleistungen mit den eingebauten Daten überein', async () => {
    const { readFileSync } = await import('node:fs');
    const { ratesFromXml } = await import('../src/lib/stbvvRates.js');
    const { STANDARD_SERVICES } = await import('../src/data/standard-services.js');
    const xml = readFileSync(new URL('./fixtures/stbgebv.xml', import.meta.url), 'utf8');
    const stb = STANDARD_SERVICES.filter((s) => s.kind === 'stbvv');
    const m = ratesFromXml(xml, stb.map((s) => s.paragraph));
    for (const s of stb) { const r = m.get(s.paragraph); expect(r, s.key).toBeTruthy(); expect([r!.from, r!.to, r!.base], s.key).toEqual([s.tenthFrom, s.tenthTo, s.rateBase ?? 10]); }
    expect(m.get('§ 27 Abs. 1 StBVV')).toMatchObject({ from: 0.5, to: 6, base: 20 });
  });
});
