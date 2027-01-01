import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { clientAccess, datevStaff, users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Mandanten-Zugriff: alle sehen alle (eigene zuerst); mit DATEV sehen nicht verknüpfte Mitarbeiter nur Intern; Rollen-Sperren gesondert */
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
const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers = ma) => app.inject({ method, url, headers, payload: payload as never });
const names = async (headers = ma) => (await call('GET', '/api/clients?limit=100', undefined, headers)).json().items.map((c: { name: string }) => c.name).sort();

describe('Mandanten-Zugriff', () => {
  it('ohne DATEV: alle sehen alle', async () => {
    expect(await names()).toEqual(expect.arrayContaining(['Eigener AG', 'Freigegeben AG', 'Fremd AG']));
  });
  it('mit DATEV: ohne Verknüpfung zu einem DATEV-Mitarbeiter nur „Intern“, mit Verknüpfung alle Mandanten (eigene zuerst)', async () => {
    await call('PATCH', `/api/clients/${ids['80001']}`, { ownerId: maId }, chef);
    await h.db.insert(clientAccess).values({ clientId: ids['80002']!, userId: maId }); // wie vom DATEV-Abgleich gesetzt
    await call('PUT', '/api/integrations/datev', { enabled: true, baseUrl: 'http://127.0.0.1:9/datev/api', username: '', verifyTls: true, responsibleField: '' }, chef);
    const kinds = async () => (await call('GET', '/api/clients?limit=100')).json().items.map((c: { kind: string }) => c.kind);
    expect([...new Set(await kinds())]).toEqual(['internal']); // nicht verknüpft: nur Intern
    const svc = (await call('GET', `/api/clients/${ids['80003']}/services`, undefined, chef)).json()[0];
    let hour = 6;
    const book = (clientId: string, serviceId: string) => call('POST', '/api/time/entries', { clientId, serviceId, description: 'x', startedAt: `2026-06-01T0${hour}:00:00Z`, endedAt: `2026-06-01T0${hour++}:30:00Z` });
    expect((await call('GET', `/api/clients/${ids['80003']}/services`)).statusCode).toBe(404);
    expect((await book(ids['80003']!, svc.id)).statusCode).toBe(404);
    const intern = (await call('GET', '/api/clients?limit=100')).json().items[0];
    const cat = (await call('GET', `/api/clients/${intern.id}/services`)).json()[0];
    expect((await book(intern.id, cat.id)).statusCode).toBe(201); // auf Intern buchen geht

    await h.db.insert(datevStaff).values({ datevKey: '7', name: 'Mitarbeiter, Max', userId: maId });
    expect(await names()).toEqual(expect.arrayContaining(['Eigener AG', 'Freigegeben AG', 'Fremd AG']));
    const ordered = (await call('GET', '/api/clients?limit=100')).json().items.map((c: { name: string }) => c.name);
    expect(ordered.indexOf('Fremd AG')).toBeGreaterThan(Math.max(ordered.indexOf('Eigener AG'), ordered.indexOf('Freigegeben AG')));
    expect((await book(ids['80003']!, svc.id)).statusCode).toBe(201);
    expect(await names(chef)).toContain('Fremd AG');
  });
  it('mit angebundenem DATEV sind Mandanten nur lesbar (kein Anlegen, Ändern, Löschen, keine Freigaben von Hand)', async () => {
    const id = ids['80003']!;
    expect((await call('PATCH', `/api/clients/${id}`, { name: 'Anders' }, chef)).statusCode).toBe(409);
    expect((await call('PATCH', `/api/clients/${id}`, { ownerId: maId }, chef)).statusCode).toBe(409);
    expect((await call('POST', '/api/clients', { name: 'Neu' }, chef)).statusCode).toBe(409);
    expect((await call('DELETE', `/api/clients/${id}`, undefined, chef)).statusCode).toBe(409);
    expect((await call('POST', '/api/clients/demo', {}, chef)).statusCode).toBe(409);
    expect((await call('PUT', `/api/clients/${id}/access`, { userIds: [maId] }, chef)).statusCode).toBe(404); // Endpunkt gibt es nicht mehr
    expect((await call('GET', '/api/clients?q=Fremd', undefined, chef)).json().items[0].name).toBe('Fremd AG');
  });
});
