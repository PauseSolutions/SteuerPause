import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/* ============================================================
   Simulierter Microsoft-Graph-Server (Anmeldung + Kalender-Termine).
   Bildet das Verhalten nach, auf das die App sich verlässt – ersetzt NICHT den Test gegen einen echten Tenant.
   ============================================================ */
const MAILBOX = 'abwesenheit@firma.de';
const events = new Map<string, any>();
const byTx = new Map<string, string>();
const state = { goodSecret: 'good-secret', failPosts: 0, tokenCalls: 0, calls: [] as string[], seq: 0 };

function startFake(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url!, 'http://x');
    const send = (status: number, body?: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
    state.calls.push(`${req.method} ${url.pathname}`);

    if (req.method === 'POST' && /\/oauth2\/v2\.0\/token$/.test(url.pathname)) {
      const p = new URLSearchParams(raw);
      if (p.get('client_secret') !== state.goodSecret || p.get('grant_type') !== 'client_credentials' || p.get('scope') !== 'https://graph.microsoft.com/.default')
        return send(401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.\r\nTrace ID: x' });
      return send(200, { access_token: `tok-${++state.tokenCalls}`, expires_in: 3600 });
    }
    if (!req.headers.authorization?.startsWith('Bearer tok-')) return send(401, { error: { code: 'InvalidAuthenticationToken', message: 'bad token' } });
    const m = url.pathname.match(/^\/v1\.0\/users\/([^/]+)\/(calendar|events)(?:\/(.+))?$/);
    if (!m) return send(404, { error: { code: 'NotFound', message: 'unknown' } });
    const mailbox = decodeURIComponent(m[1]!);
    if (mailbox === 'forbidden@firma.de') return send(403, { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } });
    if (mailbox !== MAILBOX) return send(404, { error: { code: 'ErrorInvalidUser', message: 'The requested user is invalid.' } });

    if (m[2] === 'calendar') return send(200, { name: 'Abwesenheiten' });
    const id = m[3] ? decodeURIComponent(m[3]) : undefined;
    if (req.method === 'POST' && !id) {
      if (state.failPosts > 0) { state.failPosts--; return send(503, { error: { code: 'ServiceUnavailable', message: 'try later' } }); }
      const body = JSON.parse(raw);
      const dup = body.transactionId && byTx.get(body.transactionId); // idempotent über transactionId
      if (dup) return send(201, { id: dup });
      const newId = `ev-${++state.seq}`;
      events.set(newId, body);
      if (body.transactionId) byTx.set(body.transactionId, newId);
      return send(201, { id: newId });
    }
    if (req.method === 'GET' && id) return events.has(id) ? send(200, { id }) : send(404, { error: { code: 'ErrorItemNotFound', message: 'gone' } });
    if (req.method === 'PATCH' && id) { if (!events.has(id)) return send(404, { error: { code: 'ErrorItemNotFound', message: 'gone' } }); events.set(id, { ...events.get(id), ...JSON.parse(raw) }); return send(200, { id }); }
    if (req.method === 'DELETE' && id) { if (!events.has(id)) return send(404, { error: { code: 'ErrorItemNotFound', message: 'gone' } }); events.delete(id); return send(204); }
    return send(405, {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })));
}

/* ============================================================ */
let fake: Awaited<ReturnType<typeof startFake>>;
let app: any;
let handle: any;
let idle: () => Promise<void>;
let syncAll: (db: any) => Promise<any>;
const cookies = new Map<string, string>();

async function login(email: string) {
  if (cookies.has(email)) return { cookie: cookies.get(email)! };
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'passwort-12345' } });
  const c = (res.headers['set-cookie'] as string).split(';')[0]!;
  cookies.set(email, c);
  return { cookie: c };
}
const subjects = () => [...events.values()].map((e) => e.subject).sort();

beforeAll(async () => {
  fake = await startFake();
  process.env.GRAPH_BASE_URL = `${fake.url}/v1.0`;
  process.env.LOGIN_BASE_URL = fake.url;
  process.env.SYNC_RETRY_MS = '5';
  const { buildApp } = await import('../src/app.js');
  const { createDb } = await import('../src/db/index.js');
  const { users, vacationEntitlements } = await import('../src/db/schema.js');
  const { hashPassword } = await import('../src/lib/auth.js');
  const m = await import('../src/lib/m365.js');
  idle = m.m365Idle;
  syncAll = m.syncAll;
  handle = await createDb({ memory: true });
  const pw = await hashPassword('passwort-12345');
  const rows = await handle.db.insert(users).values([
    { email: 'chef@t.de', name: 'Chefin', role: 'chef', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
    { email: 'ma@t.de', name: 'Mia Mitarbeiterin', role: 'ma', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
  ]).returning();
  await handle.db.insert(vacationEntitlements).values(rows.map((u: { id: string }) => ({ userId: u.id, year: 2027, days: 30 })));
  app = await buildApp(handle.db);
});
afterAll(async () => { await idle(); await app.close(); await handle.close(); fake.close(); });

const chef = () => login('chef@t.de');
const ma = () => login('ma@t.de');
const post = (headers: object, payload: object) => app.inject({ method: 'POST', url: '/api/absences', headers, payload });
const decide = (headers: object, id: string, approve: boolean) => app.inject({ method: 'POST', url: `/api/absences/${id}/decision`, headers, payload: { approve } });
const config = (headers: object, payload: object) => app.inject({ method: 'PUT', url: '/api/integrations/m365', headers, payload });
const good = { enabled: true, tenantId: 'tenant-1', clientId: 'client-1', clientSecret: 'good-secret', mailbox: MAILBOX };

describe('Office-365-Anbindung: Einrichtung', () => {
  it('nur der Chef; Pflichtfelder; Secret wird verschlüsselt gespeichert und nie ausgeliefert', async () => {
    expect((await app.inject({ url: '/api/integrations/m365', headers: await ma() })).statusCode).toBe(403);
    const initial = (await app.inject({ url: '/api/integrations/m365', headers: await chef() })).json();
    expect(initial).toMatchObject({ enabled: false, hasSecret: false, eventCount: 0 });

    // Aktivieren ohne Angaben → klare Fehlermeldung
    const bad = await config(await chef(), { enabled: true, tenantId: '', clientId: '', mailbox: '' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/Verzeichnis-ID.*Anwendungs-ID.*Client-Secret.*Postfach/);
    expect((await config(await chef(), { ...good, mailbox: 'keine-mail' })).statusCode).toBe(400);

    const saved = await config(await chef(), { ...good, enabled: false }); // erst nur speichern
    expect(saved.statusCode).toBe(200);
    expect(JSON.stringify(saved.json())).not.toContain('good-secret'); // Secret wird nie zurückgegeben
    expect(saved.json()).toMatchObject({ hasSecret: true, tenantId: 'tenant-1', mailbox: MAILBOX });

    const { m365Integration } = await import('../src/db/schema.js');
    const [row] = await handle.db.select().from(m365Integration);
    expect(row.clientSecretEnc).toMatch(/^v1:/);
    expect(row.clientSecretEnc).not.toContain('good-secret');
    const { decryptSecret } = await import('../src/lib/crypto.js');
    expect(decryptSecret(row.clientSecretEnc)).toBe('good-secret'); // Rundlauf

    // Secret leer lassen = bisheriges behalten
    await config(await chef(), { ...good, clientSecret: '', enabled: false });
    expect(decryptSecret((await handle.db.select().from(m365Integration))[0].clientSecretEnc)).toBe('good-secret');
  });

  it('Verbindungstest: Erfolg, falsches Secret, falsches/gesperrtes Postfach', async () => {
    const run = async () => (await app.inject({ method: 'POST', url: '/api/integrations/m365/test', headers: await chef() })).json();

    expect((await run()).message).toMatch(/nicht aktiviert/); // noch nicht eingeschaltet
    await config(await chef(), good);
    expect(await run()).toEqual({ ok: true, calendarName: 'Abwesenheiten' });

    await config(await chef(), { ...good, clientSecret: 'falsch' });
    const wrongSecret = await run();
    expect(wrongSecret.ok).toBe(false);
    expect(wrongSecret.message).toMatch(/Anmeldung bei Microsoft fehlgeschlagen.*Invalid client secret/);
    expect(wrongSecret.message).not.toContain('Trace ID'); // nur die erste Zeile

    await config(await chef(), { ...good, mailbox: 'niemand@firma.de' });
    expect((await run()).message).toMatch(/Postfach nicht gefunden/);
    await config(await chef(), { ...good, mailbox: 'forbidden@firma.de' });
    expect((await run()).message).toMatch(/Calendars\.ReadWrite/);

    await config(await chef(), good); // zurück auf gültig
  });
});

describe('Office-365-Anbindung: Abwesenheiten im Kalender', () => {
  it('genehmigte Abwesenheiten erscheinen, offene nicht; Krank sofort; Titel: Urlaub konkret, Krank/Sonstiges neutral', async () => {
    events.clear(); byTx.clear();
    // Urlaub beantragt (offen) → noch nichts im Kalender
    const vac = (await post(await ma(), { type: 'vacation', startDate: '2027-11-08', endDate: '2027-11-10' })).json();
    await idle();
    expect(events.size).toBe(0);

    // genehmigt → Termin
    await decide(await chef(), vac.id, true); await idle();
    expect(events.size).toBe(1);
    const ev = [...events.values()][0];
    expect(ev).toMatchObject({ subject: 'Mia Mitarbeiterin – Urlaub', isAllDay: true, showAs: 'oof', isReminderOn: false });
    expect(ev.start.dateTime).toBe('2027-11-08T00:00:00');
    expect(ev.end.dateTime).toBe('2027-11-11T00:00:00'); // ganztägig: Ende ist der Folgetag (exklusiv)
    expect(ev.start.timeZone).toBe('W. Europe Standard Time');

    // Krank: sofort (ohne Genehmigung) und neutral
    await post(await ma(), { type: 'sick', startDate: '2027-11-15', endDate: '2027-11-15' }); await idle();
    expect(subjects()).toEqual(['Mia Mitarbeiterin – Urlaub', 'Mia Mitarbeiterin – abwesend']);

    // Sonstiges: erst nach Genehmigung, neutral, ohne Begründung im Termin
    const other = (await post(await ma(), { type: 'other', startDate: '2027-11-22', endDate: '2027-11-22', note: 'Arzttermin wegen Rücken' })).json();
    await idle();
    expect(events.size).toBe(2);
    await decide(await chef(), other.id, true); await idle();
    expect(events.size).toBe(3);
    expect(JSON.stringify([...events.values()])).not.toMatch(/Arzt|Rücken|krank/i); // keine Gesundheitsdaten im Kalender

    // halber Tag
    const half = (await post(await ma(), { type: 'vacation', startDate: '2027-11-29', endDate: '2027-11-29', halfDay: true })).json();
    await decide(await chef(), half.id, true); await idle();
    expect(subjects()).toContain('Mia Mitarbeiterin – Urlaub (½ Tag)');

    // abgelehnt → nie im Kalender
    const rej = (await post(await ma(), { type: 'vacation', startDate: '2027-12-06', endDate: '2027-12-06' })).json();
    await decide(await chef(), rej.id, false); await idle();
    expect(events.size).toBe(4);

    const status = (await app.inject({ url: '/api/integrations/m365', headers: await chef() })).json();
    expect(status.eventCount).toBe(4);
    expect(status.lastError).toBeNull();
    expect(status.lastSyncAt).toBeTruthy();
  });

  it('Stornieren entfernt den Termin; Umbenennen aktualisiert die Titel', async () => {
    const { absences } = await import('../src/db/schema.js');
    const rows = await handle.db.select().from(absences);
    const urlaub = rows.find((r: any) => r.type === 'vacation' && r.startDate === '2027-11-08');
    const before = events.size;
    // Mitarbeiter dürfen nicht stornieren – nur der Chef
    expect((await app.inject({ method: 'POST', url: `/api/absences/${urlaub.id}/cancel`, headers: await ma() })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/absences/${urlaub.id}/cancel`, headers: await chef() })).statusCode).toBe(200);
    await idle();
    expect(events.size).toBe(before - 1);
    expect(subjects().some((s) => s.includes('Urlaub') && !s.includes('½'))).toBe(false);

    // Umbenennung → alle Termine der Person werden angepasst
    const meId = rows[0].userId;
    expect((await app.inject({ method: 'PATCH', url: `/api/users/${meId}`, headers: await chef(), payload: { name: 'Mia Musterfrau' } })).statusCode).toBe(200);
    await idle();
    expect(subjects().every((s) => s.startsWith('Mia Musterfrau'))).toBe(true);
  });

  it('Ausfälle werden wiederholt – ohne Doppel-Termin; verlorene Termine kommen beim Abgleich zurück', async () => {
    const before = events.size;
    state.failPosts = 2; // Microsoft ist kurz nicht erreichbar (zweimal 503)
    const v = (await post(await ma(), { type: 'vacation', startDate: '2027-12-13', endDate: '2027-12-13' })).json();
    await decide(await chef(), v.id, true); await idle();
    expect(events.size).toBe(before + 1); // genau ein neuer Termin trotz Wiederholungen

    // Jemand löscht einen Termin in Outlook von Hand → der Voll-Abgleich legt ihn wieder an
    const victim = [...events.keys()][0]!;
    events.delete(victim);
    for (const [tx, id] of byTx) if (id === victim) byTx.delete(tx);
    const sync = await app.inject({ method: 'POST', url: '/api/integrations/m365/sync', headers: await chef() });
    expect(sync.statusCode).toBe(200);
    expect(sync.json()).toMatchObject({ created: 1, failed: 0 }); // genau der gelöschte Termin kommt zurück
    expect(events.size).toBe(before + 1);
    // ein weiterer Abgleich ändert nichts mehr
    expect((await app.inject({ method: 'POST', url: '/api/integrations/m365/sync', headers: await chef() })).json()).toMatchObject({ created: 0, updated: 0, deleted: 0, failed: 0 });
    expect(events.size).toBe(before + 1);
  });

  it('Fehler werden im Status sichtbar; ohne Aktivierung passiert nichts', async () => {
    // Aktivierung aus → keine Aufrufe an Microsoft
    await config(await chef(), { ...good, enabled: false });
    const calls = state.calls.length;
    await post(await ma(), { type: 'sick', startDate: '2027-12-20', endDate: '2027-12-20' }); await idle();
    expect(state.calls.length).toBe(calls);
    expect((await app.inject({ method: 'POST', url: '/api/integrations/m365/sync', headers: await chef() })).statusCode).toBe(400);

    // dauerhafter Fehler (kein Zugriff) → lastError, kein Absturz der Anfrage
    await config(await chef(), { ...good, mailbox: 'forbidden@firma.de' });
    const r = await post(await ma(), { type: 'sick', startDate: '2027-12-21', endDate: '2027-12-21' });
    expect(r.statusCode).toBe(201); // die Abwesenheit selbst wird trotzdem gespeichert
    await idle();
    const status = (await app.inject({ url: '/api/integrations/m365', headers: await chef() })).json();
    expect(status.lastError).toMatch(/Access is denied/);
    void syncAll;
  });
});
