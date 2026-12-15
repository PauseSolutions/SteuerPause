export interface CalcItem { quantity: number; unitPriceCents: number; discountPct: number; taxRate: number }
export interface TaxLine { rate: number; netCents: number; taxCents: number }

/** Nettobetrag einer Position in Cent (Menge × Einzelpreis, abzüglich Rabatt, kaufmännisch gerundet) */
export const itemNetCents = (i: Pick<CalcItem, 'quantity' | 'unitPriceCents' | 'discountPct'>) =>
  Math.round(i.quantity * i.unitPriceCents * (1 - (i.discountPct || 0) / 100));

/** Summen: Netto je Steuersatz, darauf die Umsatzsteuer (Kleinunternehmer: keine Steuer) */
export function invoiceTotals(items: CalcItem[], smallBusiness: boolean) {
  const byRate = new Map<number, number>();
  for (const i of items) {
    const rate = smallBusiness ? 0 : i.taxRate;
    byRate.set(rate, (byRate.get(rate) ?? 0) + itemNetCents(i));
  }
  const breakdown: TaxLine[] = [...byRate.entries()].sort((a, b) => b[0] - a[0]).map(([rate, netCents]) => ({ rate, netCents, taxCents: Math.round((netCents * rate) / 100) }));
  const netCents = breakdown.reduce((s, l) => s + l.netCents, 0);
  const taxCents = breakdown.reduce((s, l) => s + l.taxCents, 0);
  return { netCents, taxCents, grossCents: netCents + taxCents, breakdown };
}
