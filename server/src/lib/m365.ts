import { createHash } from 'node:crypto';
import { eq, gte } from 'drizzle-orm';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { absences, calendarEvents, m365Integration, users } from '../db/schema.js';
import { decryptSecret } from './crypto.js';
import { addDays, fmt, parseDate } from './holidays.js';
import { localDate } from './dates.js';

/**
 * Schreibt Abwesenheiten als ganztägige Termine („Abwesend“) in einen Office-365-Kalender (Microsoft Graph,
 * App-Anmeldung mit Client-Credentials). Ändert oder entfällt eine Abwesenheit, wird der Termin angepasst bzw. gelöscht.
 *
 * Regeln:
 *  - Nur GENEHMIGTE Abwesenheiten stehen im Kalender (Krankmeldungen sind sofort genehmigt).
 *  - Titel: Urlaub konkret („Name – Urlaub“), Krank und Sonstiges neutral („Name – abwesend“) – schützt Gesundheitsdaten.
 *  - Keine Notizen/Begründungen im Termin.
 */

export interface M365Config { tenantId: string; clientId: string; clientSecret: string; mailbox: string }

export class GraphError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/* ---------------- Konfiguration ---------------- */
export async function loadIntegration(db: Db) {
  const [row] = await db.select().from(m365Integration).where(eq(m365Integration.id, 1));
  return row ?? null;
}

/** Vollständige, aktivierte Konfiguration – sonst null */
export async function loadConfig(db: Db): Promise<M365Config | null> {
  const row = await loadIntegration(db);
  if (!row?.enabled || !row.tenantId || !row.clientId || !row.clientSecretEnc || !row.mailbox) return null;
  return { tenantId: row.tenantId, clientId: row.clientId, clientSecret: decryptSecret(row.clientSecretEnc), mailbox: row.mailbox };
}

/** Zugangsdaten unabhängig vom Kalender-Schalter (E-Mail-Versand nutzt dieselbe App-Registrierung) */
export async function loadCredentials(db: Db): Promise<{ tenantId: string; clientId: string; clientSecret: string } | null> {
  const row = await loadIntegration(db);
  if (!row?.tenantId || !row.clientId || !row.clientSecretEnc) return null;
  return { tenantId: row.tenantId, clientId: row.clientId, clientSecret: decryptSecret(row.clientSecretEnc) };
}

/* ---------------- Graph-Zugriff ---------------- */
const tokens = new Map<string, { token: string; exp: number }>();

async function accessToken(cfg: M365Config, force = false): Promise<string> {
  // Der Schlüssel enthält einen Hash des Secrets: ein geändertes/falsches Secret darf nie einen alten Token wiederverwenden
  const k = `${cfg.tenantId}|${cfg.clientId}|${createHash('sha256').update(cfg.clientSecret).digest('hex').slice(0, 16)}`;
  const hit = tokens.get(k);
  if (!force && hit && hit.exp > Date.now() + 60_000) return hit.token;
  const res = await fetch(`${config.loginBase}/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
  });
  const data = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number; error_description?: string; error?: string } | null;
  if (!res.ok || !data?.access_token) {
    throw new GraphError(res.status, `Anmeldung bei Microsoft fehlgeschlagen: ${(data?.error_description ?? data?.error ?? `HTTP ${res.status}`).split('\r')[0]}`, data?.error);
  }
  tokens.set(k, { token: data.access_token, exp: Date.now() + (data.expires_in ?? 3600) * 1000 });
  return data.access_token;
}

export async function graph<T = unknown>(cfg: M365Config, method: string, path: string, body?: unknown, retried = false): Promise<T | null> {
  const token = await accessToken(cfg, retried);
  const res = await fetch(`${config.graphBase}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !retried) return graph<T>(cfg, method, path, body, true); // Token abgelaufen/widerrufen → einmal neu holen
  if (res.status === 204) return null;
  const data = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  if (!res.ok) throw new GraphError(res.status, data?.error?.message ?? `Microsoft Graph: HTTP ${res.status}`, data?.error?.code);
  return data;
}

const eventsPath = (cfg: M365Config) => `/users/${encodeURIComponent(cfg.mailbox)}/events`;

/** Verbindungstest: Anmeldung + Zugriff auf den Kalender des Postfachs */
export async function testConnection(cfg: M365Config): Promise<{ ok: true; calendarName: string } | { ok: false; message: string }> {
  try {
    await accessToken(cfg, true); // beim Test immer frisch anmelden – prüft die Zugangsdaten wirklich
    const cal = await graph<{ name?: string }>(cfg, 'GET', `/users/${encodeURIComponent(cfg.mailbox)}/calendar?$select=name`);
    return { ok: true, calendarName: cal?.name ?? 'Kalender' };
  } catch (e) {
    const err = e as GraphError;
    const hint =
      err.status === 403 ? ' (Berechtigung „Calendars.ReadWrite“ als Anwendungsberechtigung mit Administratorzustimmung prüfen – und ggf. die Zugriffsbeschränkung auf das Postfach)'
      : err.status === 404 ? ' (Postfach nicht gefunden – E-Mail-Adresse prüfen)'
      : '';
    return { ok: false, message: `${err.message}${hint}` };
  }
}

/* ---------------- Termininhalt ---------------- */
export interface AbsenceForEvent { id: string; type: 'vacation' | 'sick' | 'other'; halfDay: boolean; startDate: string; endDate: string; userName: string }

/** Windows-Zeitzonenname, den Graph für ganztägige Termine erwartet */
const graphZone = () => (config.timezone === 'Europe/Berlin' ? 'W. Europe Standard Time' : 'UTC');

export function eventFor(a: AbsenceForEvent) {
  const kind = a.type === 'vacation' ? 'Urlaub' : 'abwesend'; // Krank/Sonstiges bewusst neutral
  const end = fmt(addDays(parseDate(a.endDate), 1)); // ganztägige Termine enden am Folgetag 00:00 (exklusiv)
  return {
    subject: `${a.userName} – ${kind}${a.halfDay ? ' (½ Tag)' : ''}`,
    isAllDay: true,
    showAs: 'oof', // „Abwesend“
    isReminderOn: false,
    sensitivity: 'normal',
    start: { dateTime: `${a.startDate}T00:00:00`, timeZone: graphZone() },
    end: { dateTime: `${end}T00:00:00`, timeZone: graphZone() },
  };
}
const hashOf = (e: unknown) => createHash('sha256').update(JSON.stringify(e)).digest('hex');

/* ---------------- Abgleich einer Abwesenheit ---------------- */
export type SyncResult = 'created' | 'updated' | 'deleted' | 'unchanged';

/** `verify`: auch unveränderte Termine auf Existenz prüfen (Voll-Abgleich) – in Outlook von Hand gelöschte kommen so zurück */
export async function syncOne(db: Db, cfg: M365Config, absenceId: string, opts: { verify?: boolean } = {}): Promise<SyncResult> {
  const [a] = await db
    .select({ id: absences.id, type: absences.type, status: absences.status, halfDay: absences.halfDay, startDate: absences.startDate, endDate: absences.endDate, userName: users.name })
    .from(absences)
    .innerJoin(users, eq(users.id, absences.userId))
    .where(eq(absences.id, absenceId));
  const [map] = await db.select().from(calendarEvents).where(eq(calendarEvents.absenceId, absenceId));
  const want = a && a.status === 'approved' ? eventFor(a) : null;

  if (!want) {
    if (!map) return 'unchanged';
    try { await graph(cfg, 'DELETE', `${eventsPath(cfg)}/${encodeURIComponent(map.eventId)}`); } catch (e) { if ((e as GraphError).status !== 404) throw e; } // schon weg = ok
    await db.delete(calendarEvents).where(eq(calendarEvents.absenceId, absenceId));
    return 'deleted';
  }

  const hash = hashOf(want);
  const create = async (): Promise<SyncResult> => {
    // transactionId macht das Anlegen idempotent (kein Doppel-Termin bei Wiederholung)
    const ev = await graph<{ id: string }>(cfg, 'POST', eventsPath(cfg), { ...want, transactionId: absenceId });
    await db.insert(calendarEvents).values({ absenceId, eventId: ev!.id, payloadHash: hash }).onConflictDoUpdate({ target: calendarEvents.absenceId, set: { eventId: ev!.id, payloadHash: hash, syncedAt: new Date() } });
    return 'created';
  };
  if (!map) return create();
  if (map.payloadHash === hash) {
    if (!opts.verify) return 'unchanged';
    try {
      await graph(cfg, 'GET', `${eventsPath(cfg)}/${encodeURIComponent(map.eventId)}?$select=id`);
      return 'unchanged';
    } catch (e) {
      if ((e as GraphError).status === 404) return create(); // Termin wurde in Outlook gelöscht → neu anlegen
      throw e;
    }
  }
  try {
    await graph(cfg, 'PATCH', `${eventsPath(cfg)}/${encodeURIComponent(map.eventId)}`, want);
  } catch (e) {
    if ((e as GraphError).status === 404) return create(); // in Outlook von Hand gelöscht → neu anlegen
    throw e;
  }
  await db.update(calendarEvents).set({ payloadHash: hash, syncedAt: new Date() }).where(eq(calendarEvents.absenceId, absenceId));
  return 'updated';
}

/* ---------------- Status ---------------- */
async function setStatus(db: Db, patch: { lastError: string | null; lastSyncAt?: Date }) {
  await db.insert(m365Integration).values({ id: 1 }).onConflictDoNothing();
  await db.update(m365Integration).set(patch).where(eq(m365Integration.id, 1));
}

/* ---------------- Warteschlange (nacheinander, mit Wiederholung) ---------------- */
let chain: Promise<unknown> = Promise.resolve();
/** Wartet, bis alle eingereihten Abgleiche fertig sind (für Tests) */
export const m365Idle = async () => { await chain.catch(() => undefined); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runWithRetry(db: Db, ids: string[]) {
  let cfg: M365Config | null;
  try { cfg = await loadConfig(db); } catch { return; }
  if (!cfg) return;
  for (const id of ids) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await syncOne(db, cfg, id);
        await setStatus(db, { lastError: null, lastSyncAt: new Date() });
        break;
      } catch (e) {
        const msg = (e as Error).message;
        if (attempt === 3 || [400, 403, 404].includes((e as GraphError).status)) { // dauerhafte Fehler nicht endlos wiederholen
          await setStatus(db, { lastError: `${msg} (Abwesenheit ${id.slice(0, 8)})` }).catch(() => undefined);
          break;
        }
        await sleep(config.syncRetryMs * attempt);
      }
    }
  }
}

/** Nach Änderung einer Abwesenheit aufrufen – blockiert die Anfrage nicht; ohne aktive Anbindung passiert nichts */
export function queueAbsenceSync(db: Db, absenceId: string) {
  chain = chain.then(() => runWithRetry(db, [absenceId])).catch(() => undefined);
}

/** Alle Abwesenheiten einer Person neu abgleichen (z. B. nach Umbenennung) */
export function queueUserSync(db: Db, userId: string) {
  chain = chain
    .then(async () => {
      const rows = await db.select({ id: absences.id }).from(absences).where(eq(absences.userId, userId));
      await runWithRetry(db, rows.map((r) => r.id));
    })
    .catch(() => undefined);
}

/**
 * Voll-Abgleich (stündlich und per Knopf): heilt verpasste Änderungen. Betrachtet Abwesenheiten, die in den letzten
 * `sinceDays` Tagen endeten oder noch bevorstehen – plus alles, was schon einen Termin hat.
 */
export async function syncAll(db: Db, sinceDays = 90) {
  const cfg = await loadConfig(db);
  if (!cfg) return null;
  const cutoff = fmt(addDays(parseDate(localDate(new Date(), config.timezone)), -sinceDays));
  const recent = await db.select({ id: absences.id }).from(absences).where(gte(absences.endDate, cutoff));
  const mapped = await db.select({ id: calendarEvents.absenceId }).from(calendarEvents);
  const ids = [...new Set([...recent.map((r) => r.id), ...mapped.map((r) => r.id)])];
  const counts = { created: 0, updated: 0, deleted: 0, unchanged: 0, failed: 0 };
  let firstError: string | null = null;
  for (const id of ids) {
    try {
      counts[await syncOne(db, cfg, id, { verify: true })]++;
    } catch (e) {
      counts.failed++;
      firstError ??= (e as Error).message;
    }
  }
  await setStatus(db, { lastError: firstError, ...(counts.failed === 0 ? { lastSyncAt: new Date() } : {}) });
  return { ...counts, error: firstError };
}
