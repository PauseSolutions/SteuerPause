import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { clients, invoiceSettings, timeEntries, users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Danger Zone: Bereiche einzeln zurücksetzen; Benutzer und Stammdaten bleiben */
let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, chef: Record<string, string>, ma: Record<string, string>;
beforeAll(async () => {
  h = await createDb({ memory: true });
  const pw = await hashPassword('passwort-12345');
  const [c, m] = await h.db.insert(users).values([
    { email: 'chef@s.de', name: 'Chef', role: 'chef', employmentStart: '2026-01-01', passwordHash: pw, mustChangePassword: false },
    { email: 'ma@s.de', name: 'MA', role: 'ma', employmentStart: '2026-01-01', passwordHash: pw, mustChangePassword: false },
  ]).returning();
  chef = { authorization: `Bearer ${(await createSession(h.db, c!.id)).token}` };
  ma = { authorization: `Bearer ${(await createSession(h.db, m!.id)).token}` };
  app = await buildApp(h.db); await app.ready();
  await app.inject({ method: 'PUT', url: '/api/invoicing/settings', headers: chef, payload: { company: { name: 'X GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'A', email: 'r@x.de', phone: '030 1' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' } } });
});
afterAll(async () => { await app.close(); await h.close(); });
const call = (method: 'GET' | 'POST', url: string, headers: Record<string, string>, payload?: unknown) => app.inject({ method, url, headers, payload: payload as never });
const counts = async () => (await call('GET', '/api/admin/reset/counts', chef)).json() as Record<string, number>;
const reset = (scopes: string[], extra: Record<string, unknown> = {}) => call('POST', '/api/admin/reset', chef, { scopes, password: 'passwort-12345', confirm: 'ZURÜCKSETZEN', ...extra });

let n = 0;
async function seed() {
  const cl = await h.db.insert(clients).values({ number: String(70000 + ++n), name: 'Test AG' }).returning();
  await h.db.insert(timeEntries).values({ userId: (await h.db.select().from(users).where(eq(users.email, 'ma@s.de')))[0]!.id, clientId: cl[0]!.id, startedAt: new Date('2026-06-01T08:00:00Z'), endedAt: new Date('2026-06-01T09:00:00Z') });
  const cu = (await call('POST', '/api/invoicing/customers', chef, { name: 'Kunde', street: 'Weg', zip: '50667', city: 'Köln' })).json();
  const d = (await call('POST', '/api/invoicing/invoices', chef, { customerId: cu.id, issueDate: '2026-12-15', items: [{ title: 'X', unitPriceCents: 10000, taxRate: 19 }] })).json();
  expect((await call('POST', `/api/invoicing/invoices/${d.id}/finalize`, chef)).statusCode).toBe(200);
  await call('POST', '/api/boards', chef, { name: 'Board', visibility: 'private' });
}

describe('Danger Zone', () => {
  it('nur Chefs, nur mit Passwort und Bestätigungswort', async () => {
    await seed();
    expect((await call('POST', '/api/admin/reset', ma, { scopes: ['time'], password: 'passwort-12345', confirm: 'ZURÜCKSETZEN' })).statusCode).toBe(403);
    expect((await call('GET', '/api/admin/reset/counts', ma)).statusCode).toBe(403);
    expect((await reset(['time'], { password: 'falsch-falsch' })).statusCode).toBe(400);
    expect((await reset(['time'], { confirm: 'ja' })).statusCode).toBe(400);
    expect((await call('POST', '/api/admin/reset', chef, { scopes: [], password: 'passwort-12345', confirm: 'ZURÜCKSETZEN' })).statusCode).toBe(400);
    expect((await counts()).time).toBe(1);
  });
  it('Zeiten einzeln zurücksetzen – Mandanten, Rechnungen, Benutzer bleiben', async () => {
    const r = await reset(['time']);
    expect(r.statusCode).toBe(200); expect(r.json().deleted).toEqual({ time: 1 });
    const c = await counts();
    expect(c).toMatchObject({ time: 0, clients: 1, invoices: 1, boards: 1 });
  });
  it('Rechnungen zurücksetzen setzt auch die Nummern zurück; Kunden bleiben', async () => {
    const rr = await reset(['invoices']); if (rr.statusCode !== 200) console.log('RR', rr.body);
    expect(rr.json().deleted).toEqual({ invoices: 1 });
    const c = await counts();
    expect(c.invoices).toBe(0); expect(c.invoiceCustomers).toBe(1);
    const [row] = await h.db.select().from(invoiceSettings);
    expect((row!.data as { numbering: { counters: object } }).numbering.counters).toEqual({});
  });
  it('Mandanten zurücksetzen entfernt auch die Zeiten darauf, „Intern“ bleibt', async () => {
    await seed();
    const r = await reset(['clients', 'invoiceCustomers', 'boards']);
    expect(r.statusCode).toBe(200);
    const c = await counts();
    expect(c).toMatchObject({ time: 0, clients: 0, invoiceCustomers: 0, boards: 0 });
    expect((await h.db.select().from(clients)).every((x) => x.kind !== 'client')).toBe(true);

  });
  it('Benutzer bleiben in jedem Fall erhalten', async () => {
    await seed();
    expect((await reset(['time', 'absences', 'invoices', 'invoiceCustomers', 'clients', 'boards'])).statusCode).toBe(200);
    expect((await h.db.select().from(users)).map((u) => u.email).sort()).toEqual(['chef@s.de', 'ma@s.de']);
    expect(Object.values(await counts()).every((n) => n === 0)).toBe(true);
  });
});
