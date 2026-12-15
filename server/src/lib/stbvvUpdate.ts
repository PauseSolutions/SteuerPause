import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { STBVV_PARAGRAPH_HASHES, STBVV_PARAGRAPHS, STBVV_SOURCE, STBVV_TABLES, type FeeStep, type FeeTable } from '../data/stbvv-tables.js';
import type { Db } from '../db/index.js';
import { stbvvData } from '../db/schema.js';
import { HttpError } from './http.js';

export type TableKey = 'A' | 'B' | 'C';
export const TABLE_KEYS: TableKey[] = ['A', 'B', 'C'];
export interface Source { quelle: string; fassung: string; abgerufen: string }
export interface Active { tables: Record<TableKey, FeeTable>; source: Source; hashes: Record<string, string>; custom: boolean; appliedAt: string | null }

const BASE = 'https://www.gesetze-im-internet.de/stbgebv/';
const ANLAGE: Record<TableKey, string> = { A: 'anlage_1.html', B: 'anlage_2.html', C: 'anlage_3.html' };
export type Fetcher = (path: string) => Promise<string>;

/** Seite laden (Windows-1252, mehrere Versuche – der Server trennt gelegentlich die Verbindung) */
export const fetchLawPage: Fetcher = async (path) => {
  let last: unknown;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(BASE + path, { signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'Steuer-Pause-Portal' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new TextDecoder('windows-1252').decode(await res.arrayBuffer());
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 600 * (i + 1))); }
  }
  throw new HttpError(502, `gesetze-im-internet.de ist nicht erreichbar (${last instanceof Error ? last.message : String(last)}).`, 'upstream');
};

const decode = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
const clean = (s: string) => decode(s.replace(/<[^>]+>/g, '')).replace(/[\s ]+/g, ' ').trim();
const num = (s: string) => Number(s.replace(/[^\d,]/g, '').replace(',', '.'));

/** Tabelle (Anlage 1–3) auslesen: Zeilen „Gegenstandswert bis / volle Gebühr“ sowie Zuschlagszeilen „vom Mehrbetrag … je angefangene …“ */
export function parseTable(html: string): FeeTable {
  const rows: [number, number][] = [];
  const steps: FeeStep[] = [];
  for (const tr of html.match(/<tr[\s>][\s\S]*?<\/tr>/g) ?? []) {
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => clean(m[1]!));
    if (cells.length !== 2) continue;
    const [a, b] = cells as [string, string];
    const fee = num(b);
    if (/^[\d .]+$/.test(a) && Number.isFinite(fee) && b) { rows.push([Number(a.replace(/\D/g, '')), fee]); continue; }
    const m = /vom Mehrbetrag(?: über ([\d .]+) Euro)?(?: bis ([\d .]+) Euro)? je angefangene ([\d .]+) Euro/.exec(a);
    if (m) steps.push({ ueber: m[1] ? Number(m[1].replace(/\D/g, '')) : null, bis: m[2] ? Number(m[2].replace(/\D/g, '')) : null, je: Number(m[3]!.replace(/\D/g, '')), gebuehr: fee });
  }
  if (rows.length < 10 || !steps.length) throw new HttpError(422, 'Die Gebührentabelle konnte nicht gelesen werden (Seitenaufbau geändert?). Bitte melden.', 'validation');
  for (let i = 1; i < rows.length; i++) if (rows[i]![0] <= rows[i - 1]![0] || rows[i]![1] <= rows[i - 1]![1]) throw new HttpError(422, 'Die gelesene Gebührentabelle ist nicht aufsteigend – nicht übernommen.', 'validation');
  const lastLimit = rows[rows.length - 1]![0];
  if (!steps.some((s) => (s.ueber ?? lastLimit) === lastLimit) || steps.some((s) => s.je <= 0 || s.gebuehr <= 0)) throw new HttpError(422, 'Die Zuschläge der Gebührentabelle sind unplausibel – nicht übernommen.', 'validation');
  return { rows, steps };
}

/** Text einer Norm (ohne Seitenrahmen) für den Änderungsvergleich */
export function normText(html: string): string {
  const i = html.indexOf('class="jnheader"');
  let t = i >= 0 ? html.slice(i) : html;
  t = t.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '');
  const j = t.indexOf('zum Seitenanfang');
  if (j > 0) t = t.slice(0, j);
  return clean(t);
}
export const hashText = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 16);

export interface Fetched { tables: Record<TableKey, FeeTable>; fassung: string; hashes: Record<string, string> }

/** Anlagen 1–3 und die Gebührenparagrafen von gesetze-im-internet.de holen */
let defaultFetcher: Fetcher = fetchLawPage;
/** Nur für Tests: andere Quelle einsetzen */
export const setLawFetcher = (f: Fetcher | null) => { defaultFetcher = f ?? fetchLawPage; };
export async function fetchLaw(fetchPage: Fetcher = defaultFetcher): Promise<Fetched> {
  const tables = {} as Record<TableKey, FeeTable>;
  let fassung = '';
  for (const k of TABLE_KEYS) {
    const html = await fetchPage(ANLAGE[k]);
    tables[k] = parseTable(html);
    const f = /Fundstelle:\s*([^)]+)\)/.exec(clean(html.slice(0, html.indexOf('<table') > 0 ? html.indexOf('<table') : undefined)));
    if (k === 'A' && f) fassung = f[1]!.replace(/,\s*S\..*$/, '').trim();
  }
  const hashes: Record<string, string> = {};
  for (const p of STBVV_PARAGRAPHS) hashes[String(p)] = hashText(normText(await fetchPage(`__${p}.html`)));
  return { tables, fassung: fassung || 'unbekannt', hashes };
}

const cache = new WeakMap<Db, Active>();
const builtIn = (): Active => ({ tables: STBVV_TABLES, source: { ...STBVV_SOURCE }, hashes: { ...STBVV_PARAGRAPH_HASHES }, custom: false, appliedAt: null });

/** Aktuell gültige Tabellen: per Aktualisierung gespeicherte, sonst die eingebauten */
export async function getActive(db: Db): Promise<Active> {
  const hit = cache.get(db);
  if (hit) return hit;
  const [row] = await db.select().from(stbvvData).where(eq(stbvvData.id, 1));
  const a: Active = row
    ? { tables: row.tables as Active['tables'], source: row.source as Source, hashes: row.paragraphHashes as Record<string, string>, custom: true, appliedAt: row.appliedAt.toISOString() }
    : builtIn();
  cache.set(db, a);
  return a;
}

export async function saveActive(db: Db, f: Fetched): Promise<void> {
  const source: Source = { quelle: BASE, fassung: `StBVV, Anlagen 1–3 laut ${f.fassung}`, abgerufen: new Date().toISOString().slice(0, 10) };
  const v = { tables: f.tables, source, paragraphHashes: f.hashes, appliedAt: new Date() };
  await db.insert(stbvvData).values({ id: 1, ...v }).onConflictDoUpdate({ target: stbvvData.id, set: v });
  cache.delete(db);
}
export async function resetActive(db: Db): Promise<void> { await db.delete(stbvvData).where(eq(stbvvData.id, 1)); cache.delete(db); }

export interface TableDiff { table: TableKey; changed: boolean; rowsChanged: number; rowsAdded: number; rowsRemoved: number; stepsChanged: boolean; examples: { limit: number; old: number | null; new: number | null }[] }
export interface CheckResult {
  fassung: string; changed: boolean; tableDiffs: TableDiff[]; paragraphsChanged: number[]; expect: string;
}

/** Vergleich: neu geladene Fassung gegen die aktuell gültigen Tabellen und Paragrafen */
export function compare(active: Active, f: Fetched): CheckResult {
  const tableDiffs: TableDiff[] = TABLE_KEYS.map((k) => {
    const o = new Map(active.tables[k].rows), n = new Map(f.tables[k].rows);
    const examples: TableDiff['examples'] = [];
    let rowsChanged = 0, rowsAdded = 0, rowsRemoved = 0;
    for (const [lim, fee] of n) { if (!o.has(lim)) rowsAdded++; else if (o.get(lim) !== fee) rowsChanged++; else continue; if (examples.length < 5) examples.push({ limit: lim, old: o.get(lim) ?? null, new: fee }); }
    for (const [lim, fee] of o) if (!n.has(lim)) { rowsRemoved++; if (examples.length < 5) examples.push({ limit: lim, old: fee, new: null }); }
    const stepsChanged = JSON.stringify(active.tables[k].steps) !== JSON.stringify(f.tables[k].steps);
    return { table: k, changed: rowsChanged + rowsAdded + rowsRemoved > 0 || stepsChanged, rowsChanged, rowsAdded, rowsRemoved, stepsChanged, examples };
  });
  const paragraphsChanged = Object.keys(f.hashes).filter((p) => active.hashes[p] !== f.hashes[p]).map(Number).sort((a, b) => a - b);
  const expect = hashText(JSON.stringify({ t: f.tables, h: f.hashes }));
  return { fassung: f.fassung, changed: tableDiffs.some((d) => d.changed) || paragraphsChanged.length > 0, tableDiffs, paragraphsChanged, expect };
}
export const expectKey = (f: Fetched) => hashText(JSON.stringify({ t: f.tables, h: f.hashes }));
