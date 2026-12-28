import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { clients, datevStaff, users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';
import { nameKey, normalizeClient, readPerson } from '../src/lib/datev.js';

/* Simulierter DATEV-Server (DATEVconnect): Basic-Anmeldung, seitenweise, Zuständiger als Objekt */
const CLIENTS = Array.from({ length: 620 }, (_, i) => ({
  id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, number: 10000 + i, name: `Mandant ${i}`,
  responsible_employee: i % 3 === 0 ? { number: 7, name: 'Müller, Anna' } : i % 3 === 1 ? { number: 8, first_name: 'Bert', surname: 'Becker' } : undefined,
}));
const EMPLOYEES = [{ number: 7, name: 'Müller, Anna', email: 'ANNA@S.DE' }, { number: 8, name: 'Bert Becker' }, { number: 9, name: 'Carla Ohne-Konto' }];
const calls: string[] = []; let rejectPaging = false;
let datev: http.Server, base = '';
let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, auth: Record<string, string>;

beforeAll(async () => {
  datev = http.createServer((req, res) => {
    calls.push(req.url ?? '');
    if (req.headers.authorization !== `Basic ${Buffer.from('svc:geheim').toString('base64')}`) { res.writeHead(401).end(); return; }
    const u = new URL(req.url!, 'http://x');
    if (rejectPaging && u.searchParams.has('top')) { res.writeHead(500).end('Interner Serverfehler'); return; } const top = Number(u.searchParams.get('top') ?? 1e9); const skip = Number(u.searchParams.get('skip') ?? 0);
    const send = (a: unknown[]) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(a.slice(skip, skip + top))); };
    if (u.pathname.endsWith('/master-data/v1/clients')) return send(CLIENTS);
    if (u.pathname.endsWith('/master-data/v1/employees')) return send(EMPLOYEES);
    const resp = u.pathname.match(/\/master-data\/v1\/clients\/([^/]+)\/responsibilities$/);
    if (resp) { const i = CLIENTS.findIndex((c) => c.id === resp[1]); return send(i % 3 === 0 ? [{ employee: { number: 7, name: 'Müller, Anna' } }, { employee_id: 8 }] : i % 3 === 1 ? [{ employee_id: 8 }] : []); }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => datev.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(datev.address() as AddressInfo).port}/datev/api`;
  h = await createDb({ memory: true });
  const pw = await hashPassword('passwort-12345');
  const rows = await h.db.insert(users).values([
    { email: 'chef@s.de', name: 'Chef', role: 'chef', employmentStart: '2026-01-01', passwordHash: pw },
    { email: 'anna@s.de', name: 'Anna Müller', role: 'ma', employmentStart: '2026-01-01', passwordHash: pw },
    { email: 'bert@s.de', name: 'Bert Becker', role: 'ma', employmentStart: '2026-01-01', passwordHash: pw },
    { email: 'dora@s.de', name: 'Dora Fehlt', role: 'ma', employmentStart: '2026-01-01', passwordHash: pw },
  ]).returning();
  auth = { authorization: `Bearer ${(await createSession(h.db, rows[0]!.id)).token}` };
  app = await buildApp(h.db); await app.ready();
});
afterAll(async () => { await app.close(); await h.close(); datev.close(); });
const call = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown, headers = auth) => app.inject({ method, url, headers, payload: payload as never });
const save = (over: Record<string, unknown> = {}) => call('PUT', '/api/integrations/datev', { enabled: true, baseUrl: base, username: 'svc', password: 'geheim', verifyTls: true, responsibleField: '', ...over });

describe('Deutung der DATEV-Datensätze', () => {
  it('Namen und Zuständige in verschiedenen Formen', () => {
    expect(nameKey('Müller, Anna')).toBe(nameKey('Anna Müller'));
    expect(readPerson('Anna')).toEqual({ key: 'Anna', name: 'Anna' });
    expect(readPerson({ number: 5, first_name: 'A', last_name: 'B' })).toEqual({ key: '5', name: 'A B' });
    expect(readPerson([{ employee: { number: 3, name: 'X Y' } }])).toEqual({ key: '3', name: 'X Y' });
    expect(normalizeClient({ number: 1, name: 'K', responsible: 'Anna' }, null)?.responsible?.name).toBe('Anna');
    expect(normalizeClient({ number: 1, name: 'K', foo: { bar: { name: 'Z' } } }, 'foo.bar')?.responsible?.name).toBe('Z');
    expect(normalizeClient({ name: 'ohne Nummer' }, null)).toBeNull();
  });
});

describe('Anbindung', () => {
  it('nur Teamleitung; Passwort wird nie ausgeliefert', async () => {
    const r = await save();
    expect(r.statusCode).toBe(200); expect(r.json().hasPassword).toBe(true); expect(r.body).not.toContain('geheim');
    const anna = (await h.db.select().from(users).where(eq(users.email, 'anna@s.de')))[0]!;
    const ma = { authorization: `Bearer ${(await createSession(h.db, anna.id)).token}` };
    expect((await call('GET', '/api/integrations/datev', undefined, ma)).statusCode).toBe(403);
    expect((await call('POST', '/api/integrations/datev/sync', undefined, ma)).statusCode).toBe(403);
  });
  it('falsches Passwort wird verständlich gemeldet', async () => {
    await save({ password: 'falsch' });
    const t = (await call('POST', '/api/integrations/datev/test')).json();
    expect(t.ok).toBe(false); expect(t.message).toContain('Anmeldung');
    await save();
  });
  it('Test: zählt Mandanten (mehrere Seiten), erkennt das Feld, zeigt Rohdaten', async () => {
    const t = (await call('POST', '/api/integrations/datev/test')).json();
    expect(t.ok).toBe(true); expect(t.clients).toBe(620); expect(t.employees).toBe(3);
    expect(t.responsibilities.withData).toBeGreaterThan(0); expect(t.message).toContain('Zuständigkeiten'); expect(t.sample.number).toBe(10000);
  });
  it('Abgleich: Mandanten, Betreuer über E-Mail/Name zugeordnet, Standard-Leistungen', async () => {
    const r = (await call('POST', '/api/integrations/datev/sync')).json();
    expect(r.summary).toMatchObject({ clientsCreated: 620, staffTotal: 3, staffMatched: 2, staffUnmatched: 1 });
    const anna = (await h.db.select().from(users).where(eq(users.email, 'anna@s.de')))[0]!;
    const c0 = (await h.db.select().from(clients).where(eq(clients.number, '10000')))[0]!;
    expect(c0.ownerId).toBe(anna.id); expect(c0.source).toBe('datev');
    const o = (await call('GET', '/api/integrations/datev/overview')).json();
    expect(o.clients.total).toBe(620); expect(o.clients.withoutResponsible).toBe(206);
    expect(o.users.find((u: { name: string }) => u.name === 'Dora Fehlt').inDatev).toBe(false);
    expect(o.staff.find((s: { name: string }) => s.name === 'Carla Ohne-Konto').userId).toBeNull();
  });
  it('Server lehnt top/skip mit 500 ab: es wird ohne Paging gelesen', async () => {
    rejectPaging = true;
    const t = (await call('POST', '/api/integrations/datev/test')).json();
    rejectPaging = false;
    expect(t.ok).toBe(true); expect(t.clients).toBe(620);
  });
  it('zweiter Abgleich ändert nichts; Mandant aus DATEV entfernt wird archiviert', async () => {
    const again = (await call('POST', '/api/integrations/datev/sync')).json();
    expect(again.summary).toMatchObject({ clientsCreated: 0, clientsUpdated: 0, clientsArchived: 0 });
    CLIENTS.pop();
    const r = (await call('POST', '/api/integrations/datev/sync')).json();
    expect(r.summary.clientsArchived).toBe(1);
  });
  it('manuelle Zuordnung überträgt die Betreuung auf die Mandanten', async () => {
    const o = (await call('GET', '/api/integrations/datev/overview')).json();
    const carla = o.staff.find((s: { name: string }) => s.name === 'Carla Ohne-Konto');
    const dora = o.users.find((u: { name: string }) => u.name === 'Dora Fehlt');
    // Carla hat keine Mandanten – Mapping über Bert testen: auf Dora umhängen
    const bert = o.staff.find((s: { name: string }) => s.name === 'Bert Becker');
    const r = await call('PUT', `/api/integrations/datev/staff/${bert.id}`, { userId: dora.id });
    expect(r.statusCode).toBe(200);
    const c1 = (await h.db.select().from(clients).where(eq(clients.number, '10001')))[0]!;
    expect(c1.ownerId).toBe(dora.id);
    expect(carla).toBeTruthy();
  });
  it('Zuständigkeit nur mit Mitarbeiter-Kennung (GUID) wird über die Mitarbeiterliste aufgelöst', async () => {
    const r = await call('POST', '/api/integrations/datev/push', {
      clients: [{ number: 99002, name: 'Kennung GmbH', responsibilities: [{ employee_id: 'guid-anna' }] }],
      employees: [{ id: 'guid-anna', number: 7, name: 'Müller, Anna', email: 'anna@s.de' }],
    });
    expect(r.statusCode).toBe(200);
    const anna = (await h.db.select().from(users).where(eq(users.email, 'anna@s.de')))[0]!;
    expect((await h.db.select().from(clients).where(eq(clients.number, '99002')))[0]?.ownerId).toBe(anna.id);
  });
  it('DATEV-Mitarbeiter: Anzeigename („Nachname, Vorname“) wird zugeordnet; Status inaktiv → Mandant archiviert', async () => {
    const r = await call('POST', '/api/integrations/datev/push', {
      clients: [{ number: 99003, name: 'Ruhend GmbH', status: 'inactive' }, { number: 99004, name: 'Aktiv GmbH', status: 'active' }],
      employees: [{ number: 1, display_name: 'Becker, Bert', name: 'Becker', status: 'active', id: 'e1' }],
    });
    expect(r.statusCode).toBe(200);
    expect((await h.db.select().from(clients).where(eq(clients.number, '99003')))[0]?.active).toBe(false);
    expect((await h.db.select().from(clients).where(eq(clients.number, '99004')))[0]?.active).toBe(true);
    const o = (await call('GET', '/api/integrations/datev/overview')).json();
    expect(o.staff.find((s: { name: string }) => s.name === 'Becker, Bert')).toBeTruthy();
  });
  it('Zuständigkeiten aus DATEV bestimmen, wer welche Mandanten sieht', async () => {
    await save();
    expect((await call('POST', '/api/integrations/datev/sync', {})).statusCode).toBe(200);
    const anna = (await h.db.select().from(users).where(eq(users.email, 'anna@s.de')))[0]!; const bert = { id: (await h.db.select().from(datevStaff).where(eq(datevStaff.datevKey, '8')))[0]!.userId! }; // Mitarbeiter 8 (Zuordnung aus früheren Tests)
    const hd = (u: { id: string }) => createSession(h.db, u.id).then((t) => ({ authorization: `Bearer ${t.token}` }));
    expect((await call('PUT', '/api/settings', { clientAccessRestricted: true })).statusCode).toBe(200);
    const seen = async (u: { id: string }) => (await call('GET', '/api/clients?limit=100&q=Mandant 1', undefined, await hd(u))).json();
    const a = await seen(anna); const b = await seen(bert);
    expect(a.items.every((c: { number: string }) => (Number(c.number) - 10000) % 3 === 0)).toBe(true); // Anna: nur i % 3 = 0
    expect(b.items.every((c: { number: string }) => (Number(c.number) - 10000) % 3 !== 2)).toBe(true); // Bert: i % 3 = 0 oder 1, nie 2
    expect(a.total).toBeGreaterThan(0); expect(b.total).toBeGreaterThan(a.total);
    await call('PUT', '/api/settings', { clientAccessRestricted: false });
  });
  it('Push per Skript: rohe DATEV-Antworten, ohne Archivieren', async () => {
    const r = await call('POST', '/api/integrations/datev/push', { clients: [{ number: 99001, name: 'Neu GmbH', responsible: 'Anna Müller' }], employees: [] });
    expect(r.statusCode).toBe(200); expect(r.json().received).toMatchObject({ clients: 1, recognized: 1 });
    expect((await h.db.select().from(clients).where(eq(clients.number, '99001')))[0]?.active).toBe(true);
    expect((await call('POST', '/api/integrations/datev/push', { clients: [{ foo: 1 }] })).statusCode).toBe(400);
    expect((await call('POST', '/api/integrations/datev/push', { clients: [] }, {})).statusCode).toBe(401);
  });
});
