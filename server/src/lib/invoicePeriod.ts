import { z } from 'zod';

/**
 * Leistungszeitraum einer Rechnungsposition: Monate (von/bis als „JJJJ-MM“) oder Jahre (von/bis als „JJJJ“).
 * Die Menge der Position ist die Anzahl der Monate bzw. Jahre – so wird „4/27 bis 6/27“ als 3 Monate abgerechnet.
 */
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Monat als JJJJ-MM');
const year = z.string().regex(/^\d{4}$/, 'Jahr als JJJJ');
export const periodSchema = z.discriminatedUnion('unit', [
  z.object({ unit: z.literal('month'), from: month, to: month }),
  z.object({ unit: z.literal('year'), from: year, to: year }),
]);
export type ItemPeriod = z.infer<typeof periodSchema>;
export const MAX_PERIODS = 120;

const idx = (p: ItemPeriod, v: string) => (p.unit === 'month' ? Number(v.slice(0, 4)) * 12 + Number(v.slice(5, 7)) - 1 : Number(v));

/** Anzahl der Monate/Jahre von … bis … (einschließlich); 0, wenn „bis“ vor „von“ liegt */
export const periodCount = (p: ItemPeriod) => Math.max(0, idx(p, p.to) - idx(p, p.from) + 1);

export const periodUnitName = (p: ItemPeriod, n = periodCount(p)) => (p.unit === 'month' ? (n === 1 ? 'Monat' : 'Monate') : n === 1 ? 'Jahr' : 'Jahre');

const mm = (v: string) => `${v.slice(5, 7)}/${v.slice(0, 4)}`;
/** Text für die Rechnung: „Monat 11/2026“, „Zeitraum 04/2027 – 06/2027 (3 Monate)“, „Jahr 2026“ */
export function periodLabel(p: ItemPeriod): string {
  const n = periodCount(p);
  const a = p.unit === 'month' ? mm(p.from) : p.from, b = p.unit === 'month' ? mm(p.to) : p.to;
  if (n <= 1) return `${p.unit === 'month' ? 'Monat' : 'Jahr'} ${a}`;
  return `Zeitraum ${a} – ${b} (${n} ${periodUnitName(p, n)})`;
}

/** Prüft von ≤ bis und die Obergrenze; wirft eine verständliche Meldung */
export function assertPeriod(p: ItemPeriod): string | null {
  const n = periodCount(p);
  if (n < 1) return 'Im Leistungszeitraum muss „bis“ gleich oder nach „von“ liegen.';
  if (n > MAX_PERIODS) return `Der Leistungszeitraum darf höchstens ${MAX_PERIODS} ${p.unit === 'month' ? 'Monate' : 'Jahre'} umfassen.`;
  return null;
}
