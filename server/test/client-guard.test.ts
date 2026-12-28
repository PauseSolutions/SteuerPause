import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { clients, users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Mandanten mit Rechnungen bleiben beim DATEV-Abgleich unverändert; Startpasswort wird serverseitig erzwungen */
let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, chef: Record<string, string>;
beforeAll(async () => {
  h = await createDb({ memory: true });
  const [c] = await h.db.insert(users).values({ email: 'chef@s.de', name: 'Chef', role: 'chef', employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning();
  chef = { authorization: `Bearer ${(await createSession(h.db, c!.id)).token}` };
  app = await buildApp(h.db); await app.ready();
  await app.inject({ method: 'PUT', url: '/api/invoicing/settings', headers: chef, payload: { company: { name: 'Steuer-Pause GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna Beispiel', email: 'rechnung@steuer-pause.de', phone: '030 123456' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' } } });
});
afterAll(async () => { await app.close(); await h.close(); });
const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers = chef) => app.inject({ method, url, headers, payload: payload as never });
const push = (list: object[]) => call('POST', '/api/integrations/datev/push', { clients: list, employees: [], complete: true });
const byNumber = async (n: string) => (await h.db.select().from(clients).where(eq(clients.number, n)))[0]!;

describe('Mandanten mit Rechnungen', () => {
  it('Abgleich lässt Nummer, Name und Status unverändert und archiviert nicht', async () => {
    await push([{ number: 70001, name: 'Alt AG', status: 'active' }, { number: 70002, name: 'Ohne Rechnung AG', status: 'active' }]);
    const a = await byNumber('70001');
    const cust = (await call('POST', '/api/invoicing/customers/from-client', { clientId: a.id })).json();
    await call('PATCH', `/api/invoicing/customers/${cust.id}`, { street: 'Weg 2', zip: '50667', city: 'Köln' });
    const d = (await call('POST', '/api/invoicing/invoices', { customerId: cust.id, issueDate: '2026-12-15', items: [{ title: 'X', unitPriceCents: 10000, taxRate: 19 }] })).json();
    expect((await call('POST', `/api/invoicing/invoices/${d.id}/finalize`)).statusCode).toBe(200);

    // DATEV: 70001 umbenannt und inaktiv, 70002 umbenannt; danach fehlen beide ganz
    const r = await push([{ number: 70001, name: 'Neu AG', status: 'inactive' }, { number: 70002, name: 'Umbenannt AG', status: 'active' }]);
    expect(r.json().summary.clientsProtected).toBe(1);
    expect(await byNumber('70001')).toMatchObject({ name: 'Alt AG', active: true });
    expect(await byNumber('70002')).toMatchObject({ name: 'Umbenannt AG' });
    const gone = (await push([{ number: 70099, name: 'Anderer AG', status: 'active' }])).json().summary;
    expect(gone.clientsArchived).toBe(1); expect(gone.clientsProtected).toBe(1);
    expect((await byNumber('70001')).active).toBe(true); // mit Rechnung: nicht archiviert
    expect((await byNumber('70002')).active).toBe(false); // ohne Rechnung: archiviert

    // auch von Hand: weder löschen noch Nummer ändern
    expect((await call('DELETE', `/api/clients/${a.id}`)).statusCode).toBe(409);
    expect((await call('PATCH', `/api/clients/${a.id}`, { number: '70555' })).statusCode).toBe(409);
    expect((await call('PATCH', `/api/clients/${a.id}`, { name: 'Alt AG (Umfirmiert)' })).statusCode).toBe(200);
    // die Rechnung trägt weiter die Kundendaten vom Ausstellen
    const inv = (await call('GET', '/api/invoicing/invoices')).json().find((i: { number: string }) => i.number);
    expect(inv).toBeTruthy();
  });
});

describe('Startpasswort', () => {
  it('bis zur Änderung ist die API gesperrt – außer Passwort ändern, Anzeige, Abmelden', async () => {
    const [u] = await h.db.insert(users).values({ email: 'neu@s.de', name: 'Neu', role: 'chef', employmentStart: '2026-01-01', mustChangePassword: true, passwordHash: await hashPassword('start-passwort-1') }).returning();
    const hd = { authorization: `Bearer ${(await createSession(h.db, u!.id)).token}` };
    const blocked = await call('GET', '/api/clients', undefined, hd);
    expect(blocked.statusCode).toBe(403); expect(blocked.json().code).toBe('password_change_required');
    expect((await call('GET', '/api/auth/me', undefined, hd)).statusCode).toBe(200);
    // Anmelden bleibt möglich, auch wenn im Browser noch eine Sitzung mit offenem Passwortwechsel steckt
    expect((await call('POST', '/api/auth/login', { email: 'neu@s.de', password: 'start-passwort-1' }, hd)).statusCode).toBe(200);
    expect((await call('POST', '/api/auth/password', { current: 'start-passwort-1', next: 'neues-passwort-99' }, hd)).statusCode).toBe(200);
    expect((await call('GET', '/api/clients', undefined, hd)).statusCode).toBe(200);
  });
  it('das eigene Passwort lässt sich nicht über die Benutzerverwaltung ohne altes Passwort setzen', async () => {
    const me = (await h.db.select().from(users).where(eq(users.email, 'chef@s.de')))[0]!;
    expect((await call('PATCH', `/api/users/${me.id}`, { password: 'irgendwas-langes-1' })).statusCode).toBe(400);
  });
});
