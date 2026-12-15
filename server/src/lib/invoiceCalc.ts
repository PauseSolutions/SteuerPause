export interface CalcItem { quantity: number; unitPriceCents: number; discountPct: number; taxRate: number }
export interface TaxLine { rate: number; netCents: number; taxCents: number; /** auf diesen Steuersatz entfallender Anteil des Gesamtrabatts */ discountCents?: number }

/** Nettobetrag einer Position in Cent (Menge × Einzelpreis, abzüglich Rabatt, kaufmännisch gerundet) */
export const itemNetCents = (i: Pick<CalcItem, 'quantity' | 'unitPriceCents' | 'discountPct'>) =>
  Math.round(i.quantity * i.unitPriceCents * (1 - (i.discountPct || 0) / 100));

export interface TotalDiscount { pct: number; cents: number }

/** Gesamtrabatt in Cent: Prozent hat Vorrang vor einem festen Betrag, nie mehr als die Zwischensumme */
export const discountAmount = (subtotal: number, d?: Partial<TotalDiscount>) => {
  const a = Math.abs(subtotal); // Stornorechnungen haben negative Summen: der Rabatt wird dann mit negativem Vorzeichen abgezogen
  return (subtotal < 0 ? -1 : 1) * Math.max(0, Math.min(a, d?.pct ? Math.round((a * d.pct) / 100) : Math.abs(d?.cents ?? 0)));
};

/** Summen: Netto je Steuersatz, Gesamtrabatt anteilig auf die Steuersätze verteilt, darauf die Umsatzsteuer (Kleinunternehmer: keine Steuer) */
export function invoiceTotals(items: CalcItem[], smallBusiness: boolean, discount?: Partial<TotalDiscount>) {
  const byRate = new Map<number, number>();
  for (const i of items) {
    const rate = smallBusiness ? 0 : i.taxRate;
    byRate.set(rate, (byRate.get(rate) ?? 0) + itemNetCents(i));
  }
  const rates = [...byRate.entries()].sort((a, b) => b[0] - a[0]);
  const subtotalCents = rates.reduce((s, [, n]) => s + n, 0);
  const discountAmountCents = discountAmount(subtotalCents, discount);
  let left = discountAmountCents;
  const breakdown: TaxLine[] = rates.map(([rate, gross], k) => {
    const prop = Math.round((discountAmountCents * gross) / (subtotalCents || 1));
    const share = k === rates.length - 1 ? left : Math.abs(prop) > Math.abs(left) ? left : prop;
    left -= share;
    const netCents = gross - share;
    return { rate, netCents, taxCents: Math.round((netCents * rate) / 100), discountCents: share };
  });
  const netCents = breakdown.reduce((s, l) => s + l.netCents, 0);
  const taxCents = breakdown.reduce((s, l) => s + l.taxCents, 0);
  return { subtotalCents, discountAmountCents, netCents, taxCents, grossCents: netCents + taxCents, breakdown };
}
