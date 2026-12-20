import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { STBVV_PARAGRAPH_HASHES, STBVV_PARAGRAPHS, STBVV_SOURCE, STBVV_TABLES, type FeeStep, type FeeTable } from '../data/stbvv-tables.js';
import type { Db } from '../db/index.js';
import { stbvvData } from '../db/schema.js';
import { HttpError } from './http.js';

export type TableKey = 'A' | 'B' | 'C';
export const TABLE_KEYS: TableKey[] = ['A', 'B', 'C'];
const ANLAGE: Record<TableKey, string> = { A: 'Anlage 1', B: 'Anlage 2', C: 'Anlage 3' };
export interface Source { quelle: string; fassung: string; abgerufen: string }
export interface Active { tables: Record<TableKey, FeeTable>; source: Source; hashes: Record<string, string>; custom: boolean; appliedAt: string | null }

const BASE = 'https://www.gesetze-im-internet.de/stbgebv/';
const ZIP_URL = `${BASE}xml.zip`;
/** Liefert die komplette Verordnung als XML-Text */
export type Fetcher = () => Promise<string>;

/** Erste Datei eines ZIP-Archivs entpacken (nur gespeichert/deflate – das Archiv enthält eine einzige XML-Datei) */
export function unzipFirstXml(buf: Buffer): string {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70_000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new HttpError(422, 'Das heruntergeladene Archiv ist kein gültiges ZIP.', 'validation');
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0 && buf.readUInt32LE(p) === 0x02014b50; n--) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commLen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commLen;
    if (!/\.xml$/i.test(name)) continue;
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const data = buf.subarray(start, start + csize);
    if (method === 0) return data.toString('utf8');
    if (method === 8) return inflateRawSync(data).toString('utf8');
    throw new HttpError(422, 'Das ZIP-Archiv verwendet ein nicht unterstütztes Format.', 'validation');
  }
  throw new HttpError(422, 'Im heruntergeladenen Archiv fehlt die XML-Datei.', 'validation');
};

/** Offizielles XML (xml.zip) von gesetze-im-internet.de laden – mehrere Versuche, der Server trennt gelegentlich die Verbindung */
export const fetchLawXml: Fetcher = async () => {
  let last: unknown;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(ZIP_URL, { signal: AbortSignal.timeout(30_000), headers: { 'user-agent': 'Steuer-Pause-Portal' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.subarray(0, 5).toString('utf8') === '<?xml' ? buf.toString('utf8') : unzipFirstXml(buf);
    } catch (e) { if (e instanceof HttpError) throw e; last = e; await new Promise((r) => setTimeout(r, 600 * (i + 1))); }
  }
  throw new HttpError(502, `gesetze-im-internet.de ist nicht erreichbar (${last instanceof Error ? `${last.message}${last.cause instanceof Error ? `: ${last.cause.message}` : ''}` : String(last)}).`, 'upstream');
};

const decode = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const clean = (s: string) => decode(s.replace(/<BR\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const num = (s: string) => Number(s.replace(/[^\d,]/g, '').replace(',', '.'));

/** Die einzelnen Normen (Paragrafen, Anlagen) des XML: Kennung („§ 24“, „Anlage 1“) → XML der Norm */
export function norms(xml: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const n of xml.match(/<norm\b[\s\S]*?<\/norm>/g) ?? []) { const e = /<enbez>([^<]*)<\/enbez>/.exec(n); if (e) m.set(decode(e[1]!).trim(), n); }
  return m;
}

/** Tabelle (Anlage 1–3) auslesen: Zeilen „Gegenstandswert bis / volle Gebühr“ sowie Zuschlagszeilen „vom Mehrbetrag … je angefangene …“ */
export function parseTable(normXml: string): FeeTable {
  const rows: [number, number][] = [];
  const steps: FeeStep[] = [];
  for (const tr of normXml.match(/<row\b[\s\S]*?<\/row>/g) ?? []) {
    const cells = [...tr.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/g)].map((m) => clean(m[1]!));
    if (cells.length !== 2) continue;
    const [a, b] = cells as [string, string];
    const fee = num(b);
    if (/^[\d .]+$/.test(a) && Number.isFinite(fee) && b) { rows.push([Number(a.replace(/\D/g, '')), fee]); continue; }
    const m = /vom Mehrbetrag(?: über ([\d .]+) Euro)?(?: bis ([\d .]+) Euro)? je angefangene ([\d .]+) Euro/.exec(a);
    if (m) steps.push({ ueber: m[1] ? Number(m[1].replace(/\D/g, '')) : null, bis: m[2] ? Number(m[2].replace(/\D/g, '')) : null, je: Number(m[3]!.replace(/\D/g, '')), gebuehr: fee });
  }
  if (rows.length < 10 || !steps.length) throw new HttpError(422, 'Die Gebührentabelle konnte nicht gelesen werden (Aufbau des XML geändert?). Bitte melden.', 'validation');
  for (let i = 1; i < rows.length; i++) if (rows[i]![0] <= rows[i - 1]![0] || rows[i]![1] <= rows[i - 1]![1]) throw new HttpError(422, 'Die gelesene Gebührentabelle ist nicht aufsteigend – nicht übernommen.', 'validation');
  const lastLimit = rows[rows.length - 1]![0];
  if (!steps.some((s) => (s.ueber ?? lastLimit) === lastLimit) || steps.some((s) => s.je <= 0 || s.gebuehr <= 0)) throw new HttpError(422, 'Die Zuschläge der Gebührentabelle sind unplausibel – nicht übernommen.', 'validation');
  return { rows, steps };
}

/** Wortlaut einer Norm (nur der Text, ohne Metadaten) für den Änderungsvergleich */
export function normText(normXml: string): string {
  const i = normXml.indexOf('<textdaten');
  return clean(i >= 0 ? normXml.slice(i) : normXml);
}
export const hashText = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 16);

export interface Fetched { tables: Record<TableKey, FeeTable>; fassung: string; hashes: Record<string, string> }

/** Tabellen und Paragrafen-Prüfsummen aus dem XML der Verordnung */
export function parseLaw(xml: string): Fetched {
  const all = norms(xml);
  const tables = {} as Record<TableKey, FeeTable>;
  let fassung = '';
  for (const k of TABLE_KEYS) {
    const n = all.get(ANLAGE[k]);
    if (!n) throw new HttpError(422, `Im XML fehlt die ${ANLAGE[k]} (Aufbau geändert?). Bitte melden.`, 'validation');
    tables[k] = parseTable(n);
    const f = /Fundstelle:\s*([^)]+)\)/.exec(clean(n));
    if (k === 'A' && f) fassung = f[1]!.replace(/,\s*S\..*$/, '').trim();
  }
  const hashes: Record<string, string> = {};
  for (const p of STBVV_PARAGRAPHS) {
    const n = all.get(`§ ${p}`);
    if (!n) throw new HttpError(422, `Im XML fehlt § ${p} (Aufbau geändert?). Bitte melden.`, 'validation');
    hashes[String(p)] = hashText(normText(n));
  }
  return { tables, fassung: fassung || 'unbekannt', hashes };
}

let defaultFetcher: Fetcher = fetchLawXml;
/** Nur für Tests: andere Quelle einsetzen */
export const setLawFetcher = (f: Fetcher | null) => { defaultFetcher = f ?? fetchLawXml; };
/** Verordnung aus dem Internet laden (jedes Mal frisch) und auslesen */
/** Rohes XML der Verordnung (für das Auslesen der Gebührenrahmen) */
export const loadLawXml: Fetcher = async () => {
  if (defaultFetcher !== fetchLawXml) return defaultFetcher();
  // Import der Standardleistungen: ein schneller Versuch, damit der Import nie lange hängt (sonst gelten die eingebauten Werte)
  if (process.env.STBVV_XML_IMPORT === 'off') throw new Error('XML-Abruf abgeschaltet');
  const res = await fetch(ZIP_URL, { signal: AbortSignal.timeout(5_000), headers: { 'user-agent': 'Steuer-Pause-Portal' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.subarray(0, 5).toString('utf8') === '<?xml' ? buf.toString('utf8') : unzipFirstXml(buf);
};
export async function fetchLaw(fetchXml: Fetcher = defaultFetcher): Promise<Fetched> { return parseLaw(await fetchXml()); }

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
