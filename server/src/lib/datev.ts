import http from 'node:http';
import https from 'node:https';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { clientAccess, clients, clientServices, datevIntegration, datevStaff, users } from '../db/schema.js';
import { clientsWithInvoices } from './clientGuard.js';
import { decryptSecret } from './crypto.js';
import { HttpError } from './http.js';

/** Standard-Leistungen, die jeder neue Mandant bekommt (gleiche Liste wie beim manuellen Anlegen) */
const DEFAULT_SERVICES = ['Finanzbuchhaltung', 'Lohnbuchhaltung', 'Jahresabschluss / Steuererklärung', 'Steuererklärung', 'Diverses'];

export interface DatevConfig { baseUrl: string; username: string | null; password: string | null; verifyTls: boolean; clientsPath: string; employeesPath: string; responsibleField: string | null; responsibilitiesPath: string }
export interface ClientRec { datevId: string | null; number: string; name: string; responsible: { key: string; name: string } | null; /** alle in DATEV zuständigen Mitarbeiter (der erste ist der Betreuer); undefined = nicht abgerufen */ access?: { key: string; name: string }[]; /** false = in DATEV nicht (mehr) aktiv */ active?: boolean }
export interface EmployeeRec { key: string; name: string; email: string | null; /** weitere Kennungen (Kennung/Nummer), unter denen Mandanten den Mitarbeiter nennen können */ aliases?: string[] }

export const loadRow = async (db: Db) => (await db.select().from(datevIntegration).where(eq(datevIntegration.id, 1)))[0];

export async function loadConfig(db: Db): Promise<DatevConfig | null> {
  const r = await loadRow(db);
  if (!r?.enabled || !r.baseUrl) return null;
  return {
    baseUrl: r.baseUrl, username: r.username, password: r.passwordEnc ? decryptSecret(r.passwordEnc) : null, verifyTls: r.verifyTls,
    clientsPath: r.clientsPath, employeesPath: r.employeesPath, responsibleField: r.responsibleField, responsibilitiesPath: r.responsibilitiesPath,
  };
}

/* ───────────────────────── HTTP ───────────────────────── */

const MAX_BYTES = 100 * 1024 * 1024;

function explain(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  switch (err.code) {
    case 'ECONNREFUSED': return 'Der DATEV-Server lehnt die Verbindung ab (falscher Port, oder DATEVconnect läuft nicht).';
    case 'ENOTFOUND': case 'EAI_AGAIN': return 'Der Servername wird nicht gefunden (DNS). Bitte Adresse prüfen.';
    case 'ETIMEDOUT': case 'EHOSTUNREACH': case 'ENETUNREACH': return 'Der DATEV-Server ist nicht erreichbar (Netzwerk oder Firewall).';
    case 'CERT_HAS_EXPIRED': case 'DEPTH_ZERO_SELF_SIGNED_CERT': case 'SELF_SIGNED_CERT_IN_CHAIN': case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE': case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return 'Das Zertifikat des DATEV-Servers wird nicht akzeptiert. Entweder „Zertifikat nicht prüfen“ einschalten oder die Adresse so schreiben, wie sie im Zertifikat steht.';
    default: return err.message || 'Unbekannter Verbindungsfehler';
  }
}

export function getJson(cfg: DatevConfig, path: string, timeoutMs = 30_000): Promise<unknown> {
  let url: URL;
  try { url = new URL(cfg.baseUrl.replace(/\/+$/, '') + (path.startsWith('/') ? path : `/${path}`)); } catch { return Promise.reject(new HttpError(400, 'Die Adresse des DATEV-Servers ist ungültig (Beispiel: http://datev-server:58454/datev/api).')); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return Promise.reject(new HttpError(400, 'Die Adresse muss mit http:// oder https:// beginnen.'));
  const mod = url.protocol === 'https:' ? https : http;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (cfg.username) headers.authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password ?? ''}`).toString('base64')}`;
  return new Promise((resolve, reject) => {
    const req = mod.request(url, { method: 'GET', headers, timeout: timeoutMs, ...(url.protocol === 'https:' ? { rejectUnauthorized: cfg.verifyTls } : {}) }, (res) => {
      const parts: Buffer[] = []; let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BYTES) { req.destroy(new Error('Antwort zu groß')); return; } parts.push(c); });
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        const code = res.statusCode ?? 0;
        if (code === 401 || code === 403) return reject(new HttpError(502, code === 401 ? 'DATEV lehnt die Anmeldung ab (Benutzername/Passwort falsch, oder der Server verlangt Windows-Anmeldung – bitte in DATEVconnect einen Benutzer mit Basic-Anmeldung freigeben)' : 'DATEV verweigert den Zugriff (fehlende Berechtigung des Benutzers für diese Schnittstelle).', 'datev_error'));
        if (code === 404) return reject(new HttpError(502, `Die Schnittstelle ${url.pathname} gibt es nicht (404). Bitte Adresse und Pfad prüfen.`, 'datev_error'));
        if (code < 200 || code >= 300) return reject(new HttpError(502, `DATEV antwortet mit Fehler ${code}${text ? `: ${text.slice(0, 200)}` : ''}`, 'datev_error'));
        try { resolve(text ? JSON.parse(text) : []); } catch { reject(new HttpError(502, 'DATEV hat keine gültige JSON-Antwort geliefert (falsche Adresse?).', 'datev_error')); }
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('Zeitüberschreitung'), { code: 'ETIMEDOUT' })));
    req.on('error', (e) => reject(e instanceof HttpError ? e : new HttpError(502, explain(e), 'datev_error')));
    req.end();
  });
}

/* ───────────────────────── Datensätze deuten ───────────────────────── */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const txt = (v: unknown): string | null => (typeof v === 'string' ? v.trim() || null : typeof v === 'number' ? String(v) : null);

/** Liste aus verschiedenen Antwortformen herausziehen: [..] | {value:[..]} | {items:[..]} | {data:[..]} */
export function asList(body: unknown): Obj[] {
  const arr = Array.isArray(body) ? body : isObj(body) ? (['value', 'items', 'data', 'results', 'clients', 'employees'].map((k) => body[k]).find(Array.isArray) as unknown[] | undefined) ?? [] : [];
  return arr.filter(isObj);
}

const pick = (o: Obj, keys: string[]): string | null => { for (const k of keys) { const v = txt(o[k]); if (v) return v; } return null; };
const byPath = (o: Obj, path: string): unknown => path.split('.').reduce<unknown>((a, k) => (isObj(a) ? a[k] : Array.isArray(a) && /^\d+$/.test(k) ? a[Number(k)] : undefined), o);

function personName(o: Obj): string | null {
  const direct = pick(o, ['display_name', 'full_name', 'employee_name', 'name', 'caption']);
  if (direct) return direct;
  const first = pick(o, ['first_name', 'firstname', 'given_name', 'vorname']); const last = pick(o, ['surname', 'last_name', 'lastname', 'family_name', 'nachname']);
  return [first, last].filter(Boolean).join(' ') || null;
}
const staffId = (o: Obj) => pick(o, ['number', 'employee_number', 'personnel_number', 'staff_number', 'employee_id', 'responsible_employee_id', 'id', 'guid']);

/** Zuständigen aus einem beliebigen Wert lesen: Text, Zahl, Objekt oder Liste (erster Eintrag) */
export function readPerson(v: unknown): { key: string; name: string } | null {
  if (Array.isArray(v)) return readPerson(v.find((x) => x != null));
  if (typeof v === 'string' || typeof v === 'number') { const t = String(v).trim(); return t ? { key: t, name: t } : null; }
  if (!isObj(v)) return null;
  // verschachtelt, z. B. { employee: { … } }
  const inner = ['employee', 'responsible_employee', 'person'].map((k) => v[k]).find(isObj);
  if (inner && !personName(v)) return readPerson(inner);
  const name = personName(v); const id = staffId(v);
  const key = id ?? name;
  return key ? { key, name: name ?? key } : null;
}

const RESPONSIBLE_FIELDS = ['responsible_employee', 'responsible', 'responsible_person', 'employee', 'processor', 'sachbearbeiter', 'responsibilities', 'responsible_employees'];

export function detectResponsibleField(o: Obj, configured: string | null): string | null {
  if (configured) return readPerson(byPath(o, configured)) ? configured : null;
  return RESPONSIBLE_FIELDS.find((f) => readPerson(o[f])) ?? null;
}

export function normalizeClient(o: Obj, responsibleField: string | null): ClientRec | null {
  const number = pick(o, ['number', 'client_number', 'mandant_number', 'client_no']);
  const name = personName(o) ?? pick(o, ['company_name', 'company']);
  if (!number || !name) return null;
  const f = detectResponsibleField(o, responsibleField);
  const status = pick(o, ['status', 'state']);
  return { datevId: pick(o, ['id', 'guid', 'client_id']), number, name, responsible: f ? readPerson(byPath(o, f)) : null, active: status ? status.toLowerCase() === 'active' : true };
}

export function normalizeEmployee(o: Obj): EmployeeRec | null {
  const name = personName(o); const key = staffId(o) ?? name;
  if (!name || !key) return null;
  const mail = pick(o, ['email', 'mail', 'e_mail', 'email_address']) ?? (isObj(o.communication) ? pick(o.communication, ['email', 'mail']) : null);
  const aliases = ['id', 'guid', 'number', 'employee_number', 'personnel_number'].map((k) => txt(o[k])).filter((v): v is string => !!v && v !== key);
  return { key, name, email: mail && mail.includes('@') ? mail.toLowerCase() : null, aliases };
}

/** Namen vergleichbar machen: „Müller, Anna“ = „Anna Müller“ */
export const nameKey = (s: string) => s.toLowerCase().replace(/[.,;]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

/* ───────────────────────── Abruf ───────────────────────── */

const PAGE = 500;
const withQuery = (p: string, q: string) => p + (p.includes('?') ? '&' : '?') + q;

/**
 * Seitenweise lesen (top/skip wie bei DATEVconnect); ignoriert der Server das, liefert Seite 2 nichts Neues und wir hören auf.
 * Lehnt der Server die Paging-Parameter ab, wird einmal ohne Parameter gelesen.
 */
async function fetchPaged(cfg: DatevConfig, path: string, keyOf: (o: Obj) => string): Promise<Obj[]> {
  const all: Obj[] = []; const seen = new Set<string>();
  const add = (page: Obj[]) => { let fresh = 0; for (const o of page) { const k = keyOf(o); if (!seen.has(k)) { seen.add(k); all.push(o); fresh++; } } return fresh; };
  for (let skip = 0; skip < 100_000; skip += PAGE) {
    let page: Obj[];
    try { page = asList(await getJson(cfg, withQuery(path, `top=${PAGE}&skip=${skip}`))); } catch (e) {
      if (skip > 0) throw e;
      add(asList(await getJson(cfg, path))); // ohne Paging noch einmal; schlägt auch das fehl, kommt dessen Fehlermeldung
      return all;
    }
    if (add(page) === 0 || page.length < PAGE) break;
  }
  return all;
}
const recKey = (o: Obj) => pick(o, ['id', 'guid', 'number']) ?? JSON.stringify(o).slice(0, 200);

export interface ResponsibilityStats { fetched: number; withData: number; failed: number; error: string | null }

/** Zuständige eines Mandanten aus der Antwort von DATEV lesen: Liste von Zuständigkeiten, je Eintrag ein Mitarbeiter (verschachtelt oder direkt) */
export function readResponsibles(body: unknown): { key: string; name: string }[] {
  const out = new Map<string, { key: string; name: string }>();
  for (const o of asList(body)) {
    const nested = ['employee', 'responsible_employee', 'responsible', 'staff'].map((k) => readPerson(o[k])).find(Boolean);
    const p = nested ?? readPerson(o);
    if (p) out.set(p.key, p);
  }
  return [...out.values()];
}

/** Zuständigkeiten je Mandant abrufen (ein Aufruf pro Mandant, mehrere gleichzeitig). Ist der Pfad falsch (404 gleich beim Start), wird abgebrochen. */
export async function fetchResponsibilities(cfg: DatevConfig, recs: ClientRec[], limit = Infinity): Promise<ResponsibilityStats> {
  const stats: ResponsibilityStats = { fetched: 0, withData: 0, failed: 0, error: null };
  if (!cfg.responsibilitiesPath.trim()) return stats;
  const todo = recs.filter((c) => c.datevId).slice(0, limit);
  let next = 0; let stop = false;
  const worker = async () => {
    while (!stop && next < todo.length) {
      const rec = todo[next++]!;
      try {
        const people = readResponsibles(await getJson(cfg, cfg.responsibilitiesPath.replace('{id}', encodeURIComponent(rec.datevId!))));
        rec.access = people; stats.fetched++;
        if (people.length) { stats.withData++; rec.responsible ??= people[0]!; }
      } catch (e) {
        stats.failed++;
        if (stats.fetched === 0 && stats.failed >= 3) { stats.error = (e as Error).message; stop = true; } // von Anfang an nichts: Pfad stimmt nicht
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return stats;
}

export async function fetchFromDatev(cfg: DatevConfig, opts: { responsibilitiesLimit?: number } = {}): Promise<{ clients: ClientRec[]; employees: EmployeeRec[]; employeesError: string | null; rawClients: number; sample: Obj | null; responsibilities: ResponsibilityStats }> {
  const raw = await fetchPaged(cfg, cfg.clientsPath, recKey);
  const recs = raw.map((o) => normalizeClient(o, cfg.responsibleField)).filter((c): c is ClientRec => !!c);
  let employees: EmployeeRec[] = []; let employeesError: string | null = null;
  try { employees = (await fetchPaged(cfg, cfg.employeesPath, recKey)).map(normalizeEmployee).filter((e): e is EmployeeRec => !!e); } catch (e) { employeesError = (e as Error).message; }
  const responsibilities = await fetchResponsibilities(cfg, recs, opts.responsibilitiesLimit);
  return { clients: recs, employees, employeesError, rawClients: raw.length, sample: raw[0] ?? null, responsibilities };
}

/* ───────────────────────── Abgleich ins Portal ───────────────────────── */

export interface Summary { clientsCreated: number; clientsUpdated: number; clientsArchived: number; /** in DATEV anders, aber wegen Rechnungen unverändert gelassen */ clientsProtected: number; clientsNoResponsible: number; clientsUnassigned: number; staffTotal: number; staffMatched: number; staffUnmatched: number; [k: string]: number }
const chunk = <T>(a: T[], n = 200): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

/** Ordnet DATEV-Mitarbeiter den Benutzern zu (E-Mail, dann Name); von Hand gesetzte Zuordnungen bleiben */
export async function matchStaff(db: Db): Promise<void> {
  const us = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.archived, false));
  const byMail = new Map(us.map((u) => [u.email.toLowerCase(), u.id])); const byName = new Map<string, string | null>();
  for (const u of us) { const k = nameKey(u.name); byName.set(k, byName.has(k) ? null : u.id); } // doppelte Namen nicht raten
  for (const s of await db.select().from(datevStaff).where(eq(datevStaff.manual, false))) {
    const id = (s.email && byMail.get(s.email.toLowerCase())) || byName.get(nameKey(s.name)) || null;
    if (id !== s.userId) await db.update(datevStaff).set({ userId: id }).where(eq(datevStaff.id, s.id));
  }
}

/** Zuständige der Mandanten (aus DATEV) auf die Mandanten-Betreuer der Zeiterfassung übertragen */
export async function applyOwners(db: Db): Promise<void> {
  const staff = await db.select().from(datevStaff);
  const owner = new Map(staff.map((s) => [s.datevKey, s.userId]));
  const rows = await db.select({ id: clients.id, owner: clients.ownerId, resp: clients.datevResponsible }).from(clients).where(and(eq(clients.source, 'datev'), isNotNull(clients.datevResponsible)));
  for (const c of rows) {
    const want = owner.get(c.resp!) ?? null;
    if (want !== c.owner) await db.update(clients).set({ ownerId: want }).where(eq(clients.id, c.id));
  }
}

export async function ingest(db: Db, input: { clients: ClientRec[]; employees: EmployeeRec[]; archiveMissing: boolean }): Promise<Summary> {
  const sum: Summary = { clientsCreated: 0, clientsUpdated: 0, clientsArchived: 0, clientsProtected: 0, clientsNoResponsible: 0, clientsUnassigned: 0, staffTotal: 0, staffMatched: 0, staffUnmatched: 0 };
  await db.transaction(async (tx0) => {
    const tx = tx0 as unknown as Db;
    // 1. Mitarbeiter: Liste aus DATEV, dazu alle, die nur als Zuständige an Mandanten stehen
    const listedByName = new Map(input.employees.map((e) => [nameKey(e.name), e.key]));
    const resolveKey = (p: { key: string; name: string }) => input.employees.find((e) => e.key === p.key || e.aliases?.includes(p.key))?.key ?? listedByName.get(nameKey(p.name)) ?? p.key;
    for (const e of input.employees)
      await tx.insert(datevStaff).values({ datevKey: e.key, name: e.name, email: e.email, listed: true })
        .onConflictDoUpdate({ target: datevStaff.datevKey, set: { name: e.name, email: e.email, listed: true, seenAt: new Date() } });
    const resp = new Map<string, string>();
    for (const c of input.clients) if (c.responsible) resp.set(resolveKey(c.responsible), c.responsible.name);
    for (const [key, name] of resp) await tx.insert(datevStaff).values({ datevKey: key, name }).onConflictDoUpdate({ target: datevStaff.datevKey, set: { seenAt: new Date() } });
    await matchStaff(tx);
    const owner = new Map((await tx.select().from(datevStaff)).map((s) => [s.datevKey, s.userId]));

    // 2. Mandanten
    const existing = await tx.select().from(clients);
    const byNumber = new Map(existing.filter((c) => c.number).map((c) => [c.number!, c])); const byId = new Map(existing.filter((c) => c.datevId).map((c) => [c.datevId!, c]));
    const locked = await clientsWithInvoices(tx); // Mandanten mit Rechnungen: Nummer, Name, Status bleiben
    const fresh: (typeof clients.$inferInsert)[] = []; const seen = new Set<string>();
    for (const rec of input.clients) {
      if (seen.has(rec.number)) continue; seen.add(rec.number);
      const key = rec.responsible ? resolveKey(rec.responsible) : null;
      const ownerId = key ? owner.get(key) ?? null : null;
      if (!key) sum.clientsNoResponsible++; else if (!ownerId) sum.clientsUnassigned++;
      const cur = byNumber.get(rec.number) ?? (rec.datevId ? byId.get(rec.datevId) : undefined);
      if (cur) {
        if (cur.kind === 'internal') continue;
        const set: Partial<typeof clients.$inferInsert> = {};
        const protect = locked.has(cur.id);
        const wantActive = rec.active ?? true;
        const differs = cur.name !== rec.name || cur.number !== rec.number || (cur.active !== wantActive && (cur.source === 'datev' || !wantActive));
        if (protect) { if (differs) sum.clientsProtected++; } else {
          if (cur.name !== rec.name) set.name = rec.name;
          if (cur.number !== rec.number) set.number = rec.number;
          if (cur.active !== wantActive && (cur.source === 'datev' || !wantActive)) set.active = wantActive;
        }
        if (rec.datevId && cur.datevId !== rec.datevId) set.datevId = rec.datevId;
        if (cur.source !== 'datev') set.source = 'datev';
        if ((cur.datevResponsible ?? null) !== key) set.datevResponsible = key;
        if (key && cur.ownerId !== ownerId) set.ownerId = ownerId;
        if (Object.keys(set).length) { await tx.update(clients).set(set).where(eq(clients.id, cur.id)); sum.clientsUpdated++; }
      } else fresh.push({ kind: 'client', number: rec.number, name: rec.name, source: 'datev', datevId: rec.datevId, datevResponsible: key, ownerId, active: rec.active ?? true });
    }
    for (const part of chunk(fresh)) {
      const ins = await tx.insert(clients).values(part).returning({ id: clients.id });
      for (const sp of chunk(ins.flatMap((c) => DEFAULT_SERVICES.map((name, i) => ({ clientId: c.id, name, sort: i }))), 500)) await tx.insert(clientServices).values(sp);
      sum.clientsCreated += ins.length;
    }
    // 2b. Zugriff: wer in DATEV für einen Mandanten zuständig ist, darf ihn sehen (ersetzt die bisherige Freigabe dieser Mandanten)
    const withAccess = input.clients.filter((c) => c.access);
    if (withAccess.length) {
      const idOf = new Map((await tx.select({ id: clients.id, number: clients.number }).from(clients).where(eq(clients.source, 'datev'))).map((c) => [c.number, c.id]));
      const rows: { clientId: string; userId: string }[] = []; const touched: string[] = [];
      for (const rec of withAccess) {
        const clientId = idOf.get(rec.number); if (!clientId) continue;
        touched.push(clientId);
        for (const uid of new Set(rec.access!.map((p) => owner.get(resolveKey(p))).filter((u): u is string => !!u))) rows.push({ clientId, userId: uid });
      }
      for (const part of chunk(touched, 500)) await tx.delete(clientAccess).where(inArray(clientAccess.clientId, part));
      for (const part of chunk(rows, 500)) await tx.insert(clientAccess).values(part).onConflictDoNothing();
      sum.clientsWithAccess = new Set(rows.map((r) => r.clientId)).size;
    }
    // 3. Mandanten, die es in DATEV nicht mehr gibt, archivieren (nur bei vollständigem Abruf)
    if (input.archiveMissing && seen.size > 0) {
      const goneAll = existing.filter((c) => c.source === 'datev' && c.active && c.number && !seen.has(c.number));
      const gone = goneAll.filter((c) => !locked.has(c.id)).map((c) => c.id);
      sum.clientsProtected += goneAll.length - gone.length;
      for (const part of chunk(gone)) await tx.update(clients).set({ active: false }).where(inArray(clients.id, part));
      sum.clientsArchived = gone.length;
    }
    const staff = await tx.select().from(datevStaff);
    sum.staffTotal = staff.length; sum.staffMatched = staff.filter((s) => s.userId).length; sum.staffUnmatched = sum.staffTotal - sum.staffMatched;
  });
  return sum;
}

export async function recordResult(db: Db, error: string | null, summary?: Summary) {
  const set = error ? { lastError: error } : { lastError: null, lastSyncAt: new Date(), lastSummary: summary };
  await db.insert(datevIntegration).values({ id: 1, ...set }).onConflictDoUpdate({ target: datevIntegration.id, set });
}

export async function syncFromDatev(db: Db): Promise<Summary | null> {
  const cfg = await loadConfig(db);
  if (!cfg) return null;
  try {
    const r = await fetchFromDatev(cfg);
    if (r.rawClients > 0 && r.clients.length === 0) throw new HttpError(502, 'Die Mandanten wurden geliefert, aber ohne erkennbare Nummer/Name – bitte im Verbindungstest die Rohdaten prüfen.', 'datev_error');
    const sum = await ingest(db, { clients: r.clients, employees: r.employees, archiveMissing: true });
    if (r.employeesError) sum.employeesUnavailable = 1;
    sum.responsibilitiesFetched = r.responsibilities.withData;
    if (r.responsibilities.error) sum.responsibilitiesUnavailable = 1;
    await recordResult(db, null, sum);
    return sum;
  } catch (e) {
    await recordResult(db, (e as Error).message);
    throw e;
  }
}

/** Übersicht für die Seite „Abgleich“: DATEV-Mitarbeiter ↔ Benutzer, Benutzer ohne DATEV, Mandanten ohne Betreuer */
export async function overview(db: Db) {
  const staff = await db.select().from(datevStaff).orderBy(datevStaff.name);
  const counts = new Map((await db.select({ k: clients.datevResponsible, n: sql<number>`count(*)::int` }).from(clients).where(and(eq(clients.source, 'datev'), eq(clients.active, true), isNotNull(clients.datevResponsible))).groupBy(clients.datevResponsible)).map((r) => [r.k, r.n]));
  const us = await db.select({ id: users.id, name: users.name, email: users.email, active: users.active }).from(users).where(eq(users.archived, false)).orderBy(users.name);
  const linked = new Set(staff.flatMap((s) => (s.userId ? [s.userId] : [])));
  const [tot] = await db.select({ n: sql<number>`count(*)::int` }).from(clients).where(and(eq(clients.source, 'datev'), eq(clients.active, true)));
  const [none] = await db.select({ n: sql<number>`count(*)::int` }).from(clients).where(and(eq(clients.source, 'datev'), eq(clients.active, true), isNull(clients.datevResponsible)));
  const [unassigned] = await db.select({ n: sql<number>`count(*)::int` }).from(clients).where(and(eq(clients.source, 'datev'), eq(clients.active, true), isNotNull(clients.datevResponsible), isNull(clients.ownerId)));
  return {
    staff: staff.map((s) => ({ id: s.id, key: s.datevKey, name: s.name, email: s.email, userId: s.userId, manual: s.manual, listed: s.listed, clientCount: counts.get(s.datevKey) ?? 0 })),
    users: us.map((u) => ({ id: u.id, name: u.name, email: u.email, active: u.active, inDatev: linked.has(u.id) })),
    clients: { total: tot?.n ?? 0, withoutResponsible: none?.n ?? 0, responsibleNotMapped: unassigned?.n ?? 0 },
  };
}


/**
 * Rechte-Suche: probiert mögliche DATEVconnect-Pfade für Mandanten-Berechtigungen je Mitarbeiter und zeigt, was zurückkommt.
 * Bisher ist uns kein dokumentierter Endpunkt bekannt – die Ergebnisse zeigen, ob der eigene Server einen anbietet.
 */
export async function probeRights(cfg: DatevConfig): Promise<{ path: string; result: string }[]> {
  const { clients: cs, employees: es } = await fetchFromDatev(cfg);
  const c = cs.find((x) => x.datevId)?.datevId ?? '';
  const e = es[0]?.key ?? '';
  const paths = [
    '/', '/master-data', '/master-data/v1', '/master-data/v1/employees', `/master-data/v1/employees/${e}`,
    `/master-data/v1/employees/${e}/clients`, `/master-data/v1/employees/${e}/permissions`, `/master-data/v1/employees/${e}/access-rights`,
    `/master-data/v1/employees/${e}/responsibilities`, '/master-data/v1/permissions', '/master-data/v1/access-rights', '/master-data/v1/users',
    `/master-data/v1/clients/${c}`, `/master-data/v1/clients/${c}/permissions`, `/master-data/v1/clients/${c}/access-rights`,
    `/master-data/v1/clients/${c}/employees`, `/master-data/v1/clients/${c}/users`, `/master-data/v1/clients/${c}/responsibilities`,
    '/permissions', '/rights', '/users', '/authorization/v1/permissions', '/authorization/v1/users', '/client-authorization/v1/clients',
  ];
  const out: { path: string; result: string }[] = [];
  for (const path of paths) {
    try {
      const body = await getJson(cfg, path, 10_000);
      out.push({ path, result: `OK: ${JSON.stringify(body).slice(0, 300)}` });
    } catch (err) { out.push({ path, result: (err as Error).message.slice(0, 160) }); }
  }
  return out;
}
