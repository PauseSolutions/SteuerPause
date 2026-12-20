import { norms } from './stbvvUpdate.js';

/**
 * Gebührenrahmen („1/20 bis 12/20“, „5 Zehntel bis 10 Zehntel“) aus dem offiziellen XML der StBVV lesen.
 * Ergebnis je Fundstelle (z. B. „§ 24 Abs. 1 Nr. 10 StBVV“): Rahmen in ZEHNTELN einer vollen Gebühr plus der Nenner,
 * den die Verordnung selbst verwendet (10 oder 20).
 */
export interface LawRate { from: number; to: number; base: 10 | 20 }

const decode = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/** Text einer Norm; Tabellenzellen und -zeilen bleiben als „|“ bzw. „¶“ erkennbar (dort stehen Nummern und Rahmen in eigenen Spalten) */
const flat = (normXml: string) => decode(normXml.replace(/<\/entry>/g, ' | ').replace(/<\/row>/g, ' ¶ ').replace(/<\/(?:P|DT|DD)>/g, ' ¶ ').replace(/<[^>]+>/g, '')).replace(/[\s\u00a0\u202f]+/g, ' ');

const NUM = String.raw`(\d+(?:,\d+)?)`;
const UNIT = String.raw`(?:\s*\/\s*(10|20)|\s+(Zehntel|Zwanzigstel))`;
const RATE = new RegExp(`${NUM}${UNIT}\\s+bis\\s+${NUM}${UNIT}`);
/** Schreibweise „5 bis 30 Zehntel“ (Einheit nur am Ende) */
const RATE_TAIL = new RegExp(`${NUM}\\s+bis\\s+${NUM}\\s+(Zehntel|Zwanzigstel)`);
const n = (s: string) => Number(s.replace(',', '.'));

/** Erste Rahmenangabe im Text, z. B. „1/20 bis 12/20“ oder „1 Zwanzigstel bis 12 Zwanzigstel“ */
export function findRate(text: string): LawRate | null {
  const t = text.replace(/\s*\/\s*/g, '/').replace(/(\d)\s+\/(\d)/g, '$1/$2');
  const m = RATE.exec(t);
  const tail = RATE_TAIL.exec(t);
  if (tail && (!m || tail.index < m.index)) { const b = tail[3] === 'Zwanzigstel' ? 20 : 10; return { from: (n(tail[1]!) * 10) / b, to: (n(tail[2]!) * 10) / b, base: b }; }
  if (!m) return null;
  const base = (m[2] ?? (m[3] === 'Zwanzigstel' ? '20' : '10')) === '20' ? 20 : 10;
  const base2 = (m[5] ?? (m[6] === 'Zwanzigstel' ? '20' : '10')) === '20' ? 20 : 10;
  if (base !== base2) return null;
  return { from: (n(m[1]!) * 10) / base, to: (n(m[4]!) * 10) / base, base };
}

/** Nummern-Marken („10.“, „11a.“) in Tabellen („10. | Text | Rahmen“) und Aufzählungen („2. ¶ für …“), in Reihenfolge */
function itemStarts(t: string, re = /(?:^|¶|\s)(\d+[a-z]?)\.\s*(?:\||¶)/g) {
  return [...t.matchAll(re)].map((m) => ({ label: m[1]!, at: m.index! }));
}
/** Buchstaben-Unterpunkte („a) | Text | Rahmen“) innerhalb einer Nummer */
const letterStarts = (t: string) => [...t.matchAll(/(?:^|¶|\s)([a-z])\)\s*\|/g)].map((m) => ({ label: m[1]!, at: m.index! }));

/** Fundstelle auflösen: „§ 24 Abs. 1 Nr. 10 StBVV“ → Rahmen oder null, wenn die Stelle im XML nicht eindeutig zu finden ist */
export function rateFor(ref: string, all: Map<string, string>): LawRate | null {
  const m = /§\s*(\d+[a-z]?)(?:\s+Abs\.\s*(\d+))?(?:\s+Nr\.\s*(\d+)([a-z])?)?/.exec(ref);
  if (!m) return null;
  const [, par, abs, nr, letter] = m;
  const norm = all.get(`§ ${par}`);
  if (!norm) return null;
  let t = flat(norm);
  if (abs) {
    const a = new RegExp(`(?<![\\w§.])\\(${abs}\\)\\s`).exec(t);
    if (!a) { if (abs !== '1') return null; }
    else {
      t = t.slice(a.index);
      const next = new RegExp(`(?<![\\w§.])\\(${Number(abs) + 1}\\)\\s`).exec(t.slice(4));
      if (next) t = t.slice(0, next.index + 4);
    }
  }
  if (!nr) return findRate(t);
  const starts = itemStarts(t);
  const combined = letter ? starts.findIndex((x) => x.label === `${nr}${letter}`) : -1; // „11a.“ ist eine eigene Nummer (§ 24), „1a“ in § 35 ein Unterpunkt von 1.
  const i = combined >= 0 ? combined : starts.findIndex((x) => x.label === nr);
  if (i < 0) return null;
  let item = t.slice(starts[i]!.at, starts[i + 1]?.at ?? t.length);
  if (letter && combined < 0) {
    const ls = letterStarts(item);
    const k = ls.findIndex((x) => x.label === letter);
    if (k < 0) return null;
    item = item.slice(ls[k]!.at, ls[k + 1]?.at ?? item.length);
  }
  return findRate(item);
}

/** Alle Rahmen für die gewünschten Fundstellen (nur die, die sich sicher finden lassen) */
export function ratesFromXml(xml: string, refs: string[]): Map<string, LawRate> {
  const all = norms(xml);
  const out = new Map<string, LawRate>();
  for (const r of refs) { const v = rateFor(r, all); if (v) out.set(r, v); }
  return out;
}
