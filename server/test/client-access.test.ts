import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { datevStaff, users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Mandanten-Zugriff: Mitarbeiter sehen nur Betreute und Freigegebene; mit DATEV nur, wenn mit einem DATEV-Mitarbeiter verknüpft */
let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, chef: Record<string, string>, ma: Record<string, string>, maId: string;
const ids: Record<string, string> = {};
beforeAll(async () => {
  h = await createDb({ memory: true });
  const mk = async (email: string, role: 'chef' | 'ma', name: string) => (await h.db.insert(users).values({ email, name, role, employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning())[0]!;
  const c = await mk('chef@s.de', 'chef', 'Chef Boss'); const m = await mk('ma@s.de', 'ma', 'Max Mitarbeiter'); maId = m.id;
  chef = { authorization: `Bearer ${(await createSession(h.db, c.id)).token}` };
  ma = { authorization: `Bearer ${(await createSession(h.db, m.id)).token}` };
  app = await buildApp(h.db); await app.ready();
  for (const [n, name] of [['80001', 'Eigener AG'], ['80002', 'Freigegeben AG'], ['80003', 'Fremd AG']] as const) {
    const r = await app.inject({ method: 'POST', url: '/api/clients', headers: chef, payload: { name, number: n } });
    ids[n] = r.json().id;
  }
});
afterAll(async () => { await app.close(); await h.close(); });
const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown, headers = ma) => app.inject({ method, url, headers, payload: payload as never });
const names = async (headers = ma) => (await call('GET', '/api/clients?limit=100', undefined, headers)).json().items.map((c: { name: string }) => c.name).sort();

describe('Mandanten-Zugriff', () => {
  it('Standard (aus): alle sehen alle', async () => {
    expect(await names()).toEqual(expect.arrayContaining(['Eigener AG', 'Freigegeben AG', 'Fremd AG']));
  });
  it('An: Mitarbeiter sehen nur Betreute und Freigegebene (und „Intern“), die Teamleitung alle', async () => {
    await call('PATCH', `/api/clients/${ids['80001']}`, { ownerId: maId }, chef);
    expect((await call('PUT', `/api/clients/${ids['80002']}/access`, { userIds: [maId] }, chef)).statusCode).toBe(200);
    expect((await call('PUT', '/api/settings', { clientAccessRestricted: true }, chef)).statusCode).toBe(200);
    const mine = await names();
    expect(mine).toEqual(expect.arrayContaining(['Eigener AG', 'Freigegeben AG'])); expect(mine).not.toContain('Fremd AG');
    expect(await names(chef)).toContain('Fremd AG');
    // direkter Zugriff auf einen fremden Mandanten: nicht sichtbar, keine Zeit buchbar
    expect((await call('GET', `/api/clients/${ids['80003']}/services`)).statusCode).toBe(404);
    expect((await call('GET', `/api/clients/${ids['80002']}/services`)).statusCode).toBe(200);
    const svc = (await call('GET', `/api/clients/${ids['80003']}/services`, undefined, chef)).json()[0];
    const book = (cid: string, sid: string) => call('POST', '/api/time/entries', { clientId: cid, serviceId: sid, description: 'x', startedAt: '2026-06-01T08:00:00Z', endedAt: '2026-06-01T09:00:00Z' });
    expect((await book(ids['80003']!, svc.id)).statusCode).toBe(404);
    // Suche findet fremde Mandanten ebenfalls nicht
    expect((await call('GET', '/api/clients?q=Fremd')).json().items).toHaveLength(0);
  });
  it('mit DATEV: nur Mitarbeiter, die mit einem DATEV-Mitarbeiter verknüpft sind, sehen Mandanten', async () => {
    await call('PUT', '/api/integrations/datev', { enabled: true, baseUrl: 'http://127.0.0.1:9/datev/api', username: '', verifyTls: true, responsibleField: '' }, chef);
    expect(await names()).toEqual(['Intern']);
    await h.db.insert(datevStaff).values({ datevKey: '7', name: 'Mitarbeiter, Max', userId: maId });
    expect(await names()).toEqual(expect.arrayContaining(['Eigener AG', 'Freigegeben AG']));
  });
  it('Zugriffe per Liste setzen (API): Probelauf, ergänzen, ersetzen', async () => {
    const text = 'Nummer;Mitarbeiter\n80003;ma@s.de|Chef Boss\n80002;Mitarbeiter, Max\n99999;ma@s.de\n80001;Unbekannt Person\n';
    const dry = (await call('POST', '/api/clients/access/bulk', { text, dryRun: true }, chef)).json();
    expect(dry).toMatchObject({ clients: 2, grants: 3, unknownClientCount: 1, unknownUsers: ['Unbekannt Person'] });
    expect(await names()).not.toContain('Fremd AG');
    await call('POST', '/api/clients/access/bulk', { text }, chef);
    expect(await names()).toContain('Fremd AG');
    await call('POST', '/api/clients/access/bulk', { text: '80003;Chef Boss', mode: 'replace' }, chef);
    expect(await names()).not.toContain('Fremd AG');
    expect((await call('GET', `/api/clients/${ids['80003']}/access`, undefined, chef)).json().userIds).toHaveLength(1);
    expect((await call('POST', '/api/clients/access/bulk', { text }, ma)).statusCode).toBe(403);
  });
});
