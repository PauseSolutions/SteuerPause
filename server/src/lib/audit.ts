import { and, desc, eq, gte, lt, or, sql, ilike } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from '../db/index.js';
import { absences, auditLog, settings as settingsTable, timeEntries, users } from '../db/schema.js';
import { config } from '../config.js';
import { localDate } from './dates.js';

/* ------------------------------------------------------------------ Klassifizierung */
const ENTITY: [RegExp, string][] = [
  [/^\/auth\//, 'Anmeldung'],
  [/^\/time\//, 'Zeitbuchung'],
  [/^\/users\/[^/]+\/(entitlements|schedule|workdays)/, 'Mitarbeiter-Stammdaten'],
  [/^\/users/, 'Mitarbeiter'],
  [/^\/absences/, 'Abwesenheit'],
  [/^\/holidays/, 'Feiertage'],
  [/^\/settings/, 'Einstellungen'],
  [/^\/clients/, 'Mandant'],
  [/^\/invoicing\/invoices/, 'Rechnung'],
  [/^\/invoicing\/customers/, 'Rechnungs-Kunde'],
  [/^\/invoicing\/services|^\/invoicing\/standard/, 'Leistung'],
  [/^\/invoicing\/settings/, 'Rechnungs-Einstellungen'],
  [/^\/invoicing\/templates/, 'Rechnungsvorlage'],
  [/^\/invoicing/, 'Rechnungswesen'],
  [/^\/boards/, 'Aufgaben'],
  [/^\/permissions/, 'Rechte'],
  [/^\/api-keys/, 'API-Schlüssel'],
  [/^\/integrations|^\/datev/, 'Anbindung'],
  [/^\/admin\/reset/, 'Danger Zone'],
  [/^\/admin\/backup|^\/backup/, 'Sicherung'],
];
const VERB: Record<string, string> = { POST: 'angelegt', PUT: 'geändert', PATCH: 'geändert', DELETE: 'gelöscht' };
const ACTIONS: [RegExp, string][] = [
  [/\/finalize$/, 'freigegeben'], [/\/approve$/, 'freigegeben'], [/\/submit$/, 'zur Freigabe abgegeben'], [/\/return$/, 'zurückgegeben'], [/\/withdraw$/, 'zurückgezogen'],
  [/\/send$/, 'versendet'], [/\/mark-sent$/, 'als versendet markiert'], [/\/paid$/, 'Zahlungsstatus geändert'], [/\/cancel$/, 'storniert'], [/\/reminders/, 'Mahnung erstellt/versendet'],
  [/\/decide$|\/decision$/, 'entschieden'], [/\/sync$/, 'synchronisiert'], [/\/duplicate$/, 'dupliziert'], [/\/login$/, 'angemeldet'], [/\/logout$/, 'abgemeldet'],
  [/\/forgot$/, 'Passwort-Link angefordert'], [/\/reset$/, 'Passwort zurückgesetzt'], [/\/password$/, 'Passwort geändert'], [/\/import/, 'importiert'],
];
const SECRET = /pass|secret|token|hash|key|authorization|cookie/i;

function redact(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v === 'string') return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  if (typeof v !== 'object') return v;
  if (depth > 3) return '…';
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => redact(x, depth + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).slice(0, 60).map(([k, x]) => [k, SECRET.test(k) ? '•••' : redact(x, depth + 1)]));
}

const fmtTime = (d: unknown) => (d ? new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(d as string)) : '');
const hm = (d: unknown) => (d ? new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(d as string)) : '');

type Before = Record<string, unknown> | null;
declare module 'fastify' {
  interface FastifyRequest { auditBefore?: Before; auditEntity?: string }
}

/** Zustand vor einer Änderung (für „alt → neu“) */
async function loadBefore(db: Db, route: string, id: string): Promise<Before> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  try {
    if (/^\/time\/entries\/:id$/.test(route)) return ((await db.select().from(timeEntries).where(eq(timeEntries.id, id)))[0] as Before) ?? null;
    if (/^\/users\/:id$/.test(route)) { const [u] = await db.select().from(users).where(eq(users.id, id)); if (!u) return null; const { passwordHash: _p, ...rest } = u; return rest as Before; }
    if (/^\/absences\/:id$/.test(route)) return ((await db.select().from(absences).where(eq(absences.id, id)))[0] as Before) ?? null;
  } catch { /* Protokoll darf nie die eigentliche Anfrage stören */ }
  return null;
}
async function settingsBefore(db: Db): Promise<Before> {
  const [s] = await db.select().from(settingsTable).where(eq(settingsTable.id, 1));
  return (s as Before) ?? null;
}

const ipOf = (req: FastifyRequest) => req.ip ?? '';

/** Hängt die Protokollierung an alle schreibenden Anfragen der Schnittstelle (POST/PUT/PATCH/DELETE) + Anmeldeversuche */
export function registerAudit(app: FastifyInstance, db: Db) {
  app.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/api/') || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    const route = (req.routeOptions.url ?? '').replace(/^\/api/, '');
    const id = (req.params as { id?: string } | undefined)?.id;
    if (id && (req.method === 'PATCH' || req.method === 'PUT' || req.method === 'DELETE')) req.auditBefore = await loadBefore(db, route, id);
    else if (req.method === 'PUT' && route === '/settings') req.auditBefore = await settingsBefore(db);
  });

  app.addHook('onSend', async (req, reply, payload) => {
    try {
      if (!req.url.startsWith('/api/') || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return payload;
      const route = (req.routeOptions.url ?? req.url.split('?')[0]!).replace(/^\/api/, '');
      const status = reply.statusCode;
      const isAuth = route.startsWith('/auth/');
      if (status >= 400 && !(isAuth && route.endsWith('/login'))) return payload; // nur erfolgreiche Änderungen (und fehlgeschlagene Anmeldungen)
      let res: Record<string, unknown> = {};
      if (typeof payload === 'string' && payload.startsWith('{')) { try { res = JSON.parse(payload) as Record<string, unknown>; } catch { /* kein JSON */ } }
      void write(db, req, route, status, res);
    } catch { /* Protokoll darf nie die Antwort stören */ }
    return payload;
  });
}

async function write(db: Db, req: FastifyRequest, route: string, status: number, res: Record<string, unknown>) {
  try {
    const body = (req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {}) ?? {};
    const params = (req.params ?? {}) as Record<string, string>;
    const concrete = req.url.split('?')[0]!.replace(/^\/api/, '');
    let actor = req.user;
    const loginUser = (res.user as { id?: string; name?: string; role?: string } | undefined) ?? (typeof res.id === 'string' && res.email ? (res as { id: string; name?: string; role?: string }) : undefined);
    if (!actor && loginUser?.id) actor = { id: loginUser.id, name: loginUser.name ?? '', role: (loginUser.role ?? '') as never } as never;
    const entity = ENTITY.find(([re]) => re.test(route))?.[1] ?? 'Sonstiges';
    const isLogin = route.endsWith('/login');
    let verbText = ACTIONS.find(([re]) => re.test(concrete))?.[1] ?? VERB[req.method] ?? req.method;
    if (isLogin && status >= 400) verbText = 'Anmeldung fehlgeschlagen';
    const actionKey = `${entity}.${req.method.toLowerCase()}${concrete.split('/').filter((s) => s && !/^[0-9a-f-]{8,}$/i.test(s)).slice(-1)[0] ? '.' + concrete.split('/').filter((s) => s && !/^[0-9a-f-]{8,}$/i.test(s)).slice(-1)[0] : ''}`.slice(0, 80);

    // betroffene Person
    const entityId = String(params.id ?? res.id ?? '');
    let targetId = (typeof body.userId === 'string' ? body.userId : null) ?? (typeof res.userId === 'string' ? res.userId : null) ?? (typeof req.auditBefore?.userId === 'string' ? (req.auditBefore.userId as string) : null);
    if (!targetId && entity.startsWith('Mitarbeiter') && /^\/users\/[0-9a-f-]{36}/i.test(concrete)) targetId = params.id ?? null;
    if (!targetId && entity === 'Mitarbeiter' && req.method === 'POST' && typeof res.id === 'string' && concrete === '/users') targetId = res.id;
    if (!targetId && entity === 'Anmeldung' && actor) targetId = actor.id;
    let targetName = '';
    if (targetId) { const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, targetId)); targetName = u?.name ?? ''; }

    // Änderungen alt → neu
    const before = req.auditBefore;
    const changes: Record<string, { von: unknown; zu: unknown }> = {};
    if (before) for (const [k, v] of Object.entries(body)) {
      if (SECRET.test(k) || !(k in before)) continue;
      const a = before[k] instanceof Date ? (before[k] as Date).toISOString() : before[k];
      if (JSON.stringify(a) !== JSON.stringify(v)) changes[k] = { von: redact(a), zu: redact(v) };
    }

    // lesbare Zeile
    let text = `${entity} ${verbText}`;
    if (entity === 'Zeitbuchung') {
      const s = (body.startedAt as string | undefined) ?? (res.startedAt as string | undefined) ?? (before?.startedAt as Date | undefined);
      const e = (body.endedAt as string | undefined) ?? (res.endedAt as string | undefined) ?? (before?.endedAt as Date | undefined);
      const items = Array.isArray(res) ? res : (res.items as unknown[] | undefined);
      if (s) text += `: ${fmtTime(s)}${e ? `–${hm(e)}` : ''}`;
      else if (items?.length) text += ` (${items.length} Einträge)`;
      if (req.method === 'DELETE' && before?.startedAt) text += `: ${fmtTime(before.startedAt)}${before.endedAt ? `–${hm(before.endedAt)}` : ''}`;
    } else if (entity === 'Abwesenheit') {
      const t = (body.type ?? res.type ?? before?.type) as string | undefined; const a = (body.startDate ?? res.startDate ?? before?.startDate) as string | undefined; const b = (body.endDate ?? res.endDate ?? before?.endDate) as string | undefined;
      if (t) text += `: ${({ vacation: 'Urlaub', sick: 'Krank', other: 'Sonstiges' } as Record<string, string>)[t] ?? t}${a ? ` ${a.split('-').reverse().join('.')}${b && b !== a ? ` – ${b.split('-').reverse().join('.')}` : ''}` : ''}`;
      if (typeof body.status === 'string') text += ` (${body.status})`;
    } else if (entity === 'Rechnung' && typeof res.number === 'string') text += `: ${res.number}`;
    else if (typeof (body.name ?? res.name) === 'string' && !isLogin) text += `: ${String(body.name ?? res.name)}`;
    if (isLogin) text = status >= 400 ? `Anmeldung fehlgeschlagen${typeof body.email === 'string' ? ` (${body.email})` : ''}` : 'Angemeldet';
    if (targetName && !text.includes(targetName) && actor && targetId !== actor.id) text += ` – für ${targetName}`;
    else if (targetName && !text.includes(targetName) && entity !== 'Anmeldung' && entity !== 'Zeitbuchung') text += ` – ${targetName}`;
    const keys = Object.keys(changes);
    if (keys.length) text += ` (geändert: ${keys.slice(0, 6).join(', ')}${keys.length > 6 ? ' …' : ''})`;

    const via = req.user?.viaApiKey ? 'api-key' : req.headers.authorization ? 'token' : actor ? 'session' : 'anonym';
    const details = { ...(Object.keys(body).length ? { gesendet: redact(body) } : {}), ...(keys.length ? { änderungen: changes } : {}), ...(before && req.method === 'DELETE' ? { gelöscht: redact(Object.fromEntries(Object.entries(before).filter(([k]) => !SECRET.test(k)).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]))) } : {}) };
    await db.insert(auditLog).values({
      actorId: actor?.id ?? null, actorName: actor?.name ?? (typeof body.email === 'string' ? String(body.email) : ''), actorRole: String(actor?.role ?? ''), via,
      action: actionKey, entity, entityId: entityId.slice(0, 80), targetUserId: targetId, targetUserName: targetName, summary: text.slice(0, 500),
      details: Object.keys(details).length ? details : null, method: req.method, path: concrete.slice(0, 300), status, ip: ipOf(req),
    });
  } catch (e) {
    req.log.warn({ err: e }, 'Aktivitätsprotokoll: Eintrag nicht geschrieben');
  }
}

/* ------------------------------------------------------------------ Lesen (Chef) */
export interface AuditQuery { from?: string; to?: string; userId?: string; entity?: string; q?: string; limit: number; offset: number }
export async function queryAudit(db: Db, q: AuditQuery) {
  const conds = [
    q.from ? gte(auditLog.at, new Date(`${q.from}T00:00:00${offsetFor(q.from)}`)) : undefined,
    q.to ? lt(auditLog.at, new Date(new Date(`${q.to}T00:00:00${offsetFor(q.to)}`).getTime() + 86_400_000)) : undefined,
    q.userId ? or(eq(auditLog.actorId, q.userId), eq(auditLog.targetUserId, q.userId)) : undefined,
    q.entity ? eq(auditLog.entity, q.entity) : undefined,
    q.q ? or(ilike(auditLog.summary, `%${q.q}%`), ilike(auditLog.actorName, `%${q.q}%`), ilike(auditLog.targetUserName, `%${q.q}%`)) : undefined,
  ].filter(Boolean);
  const where = conds.length ? and(...conds) : undefined;
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(where);
  const items = await db.select().from(auditLog).where(where).orderBy(desc(auditLog.at)).limit(q.limit).offset(q.offset);
  const entities = (await db.selectDistinct({ e: auditLog.entity }).from(auditLog)).map((r) => r.e).sort();
  return { total: n, items, entities };
}
/** Tagesgrenzen in der Firmen-Zeitzone (Sommer-/Winterzeit: Offset des jeweiligen Tages) */
function offsetFor(date: string): string {
  const noon = new Date(`${date}T12:00:00Z`);
  const local = localDate(noon, config.timezone);
  void local;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, timeZoneName: 'longOffset' }).formatToParts(noon).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+00:00';
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(parts);
  return m ? `${m[1]}:${m[2] ?? '00'}` : '+00:00';
}
