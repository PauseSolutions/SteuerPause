/**
 * Gebührensatz als Bruch, wie ihn die Verordnung nennt: gespeichert wird in Zehnteln, angezeigt wird je nach Vorschrift in Zehnteln
 * (/10) oder Zwanzigsteln (/20) – z. B. 3,25 Zehntel = 6,5/20 (§ 27 StBVV: 1/20 bis 12/20).
 */
export type RateBase = 10 | 20;
const fmt = (n: number) => String(Math.round(n * 100) / 100).replace('.', ',');
export const rateText = (tenth: number, base: RateBase = 10) => `${fmt((tenth * base) / 10)}/${base}`;
