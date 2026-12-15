import { STBVV_TABLES, type FeeTable } from '../data/stbvv-tables.js';

export type StbvvTable = 'A' | 'B' | 'C';
export const STBVV_TABLE_NAMES: Record<StbvvTable, string> = { A: 'Tabelle A (Beratungstabelle)', B: 'Tabelle B (Abschlusstabelle)', C: 'Tabelle C (Buchführungstabelle)' };

const cents = (eur: number) => Math.round(eur * 100);

/** Volle Gebühr (10/10) in Cent für einen Gegenstandswert: Tabellenzeile, oberhalb der letzten Zeile Zuschläge je angefangene Stufe */
export function fullFeeCents(table: StbvvTable, value: number, tables: Record<StbvvTable, FeeTable> = STBVV_TABLES): number {
  const t: FeeTable = tables[table];
  const v = Math.max(0, value);
  for (const [limit, fee] of t.rows) if (v <= limit) return cents(fee);
  const [lastLimit, lastFee] = t.rows[t.rows.length - 1]!;
  let fee = lastFee;
  for (const s of t.steps) {
    const start = s.ueber ?? lastLimit;
    const end = s.bis ?? Infinity;
    if (v > start) fee += Math.ceil((Math.min(v, end) - start) / s.je - 1e-9) * s.gebuehr;
  }
  return cents(fee);
}

/** Gebühr in Cent bei einem Satz von `tenth`/10 der vollen Gebühr (z. B. 3 = 3/10), auf ganze Cent gerundet */
export function feeCents(table: StbvvTable, value: number, tenth: number, tables: Record<StbvvTable, FeeTable> = STBVV_TABLES): number {
  return Math.round((fullFeeCents(table, value, tables) * tenth) / 10);
}
