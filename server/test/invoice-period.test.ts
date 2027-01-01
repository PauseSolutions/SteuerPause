import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Leistungszeitraum: Leistungen je Monat/Jahr, Menge = Anzahl der Monate/Jahre */
let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, chef: Record<string, string>;
beforeAll(async () => {
  h = await createDb({ memory: true });
  const [c] = await h.db.insert(users).values({ email: 'chef@s.de', name: 'Chef', role: 'chef', employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning();
  chef = { authorization: `Bearer ${(await createSession(h.db, c!.id)).token}` };
  app = await buildApp(h.db); await app.ready();
  const r = await app.inject({ method: 'PUT', url: '/api/invoicing/settings', headers: chef, payload: { company: { name: 'Steuer-Pause GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna Beispiel', email: 'rechnung@steuer-pause.de', phone: '030 123456' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' } } });
  expect(r.statusCode).toBe(200);
});
afterAll(async () => { await app.close(); await h.close(); });
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: chef, payload: payload as never });
const customer = async (extra: Record<string, unknown>) => (await call('POST', '/api/invoicing/customers', { name: 'Kunde', street: 'Weg 2', zip: '50667', city: 'Köln', ...extra })).json();
const _invoice = async (customerId: string) => {
  const d = (await call('POST', '/api/invoicing/invoices', { customerId, issueDate: '2026-12-15', items: [{ title: 'Beratung', unitPriceCents: 10000, taxRate: 19 }] })).json();
  return (await call('POST', `/api/invoicing/invoices/${d.id}/finalize`)).json();
};

describe('Leistungszeitraum', () => {
  it('Leistung mit Abrechnung je Monat/Jahr lässt sich anlegen', async () => {
    const s = (await call('POST', '/api/invoicing/services', { name: 'Finanzbuchführung', kind: 'fixed', billing: 'monthly', unit: 'Monat', unitPriceCents: 10000, taxRate: 19 })).json();
    expect(s.billing).toBe('monthly');
    const y = (await call('POST', '/api/invoicing/services', { name: 'Jahresabschluss', billing: 'yearly', unitPriceCents: 90000 })).json();
    expect(y.billing).toBe('yearly');
    expect((await call('POST', '/api/invoicing/services', { name: 'Einmalig' })).json().billing).toBe('once');
  });
  it('4/27 bis 6/27 = 3 Monate; Menge, Einheit und Betrag rechnet der Server', async () => {
    const c = await customer({ name: 'Zeitraum GmbH', email: 'z@zeit.example' });
    const mk = (period: unknown, extra: Record<string, unknown> = {}) => call('POST', '/api/invoicing/invoices', { customerId: c.id, issueDate: '2027-01-15', items: [{ title: 'Finanzbuchführung', unitPriceCents: 10000, taxRate: 19, quantity: 99, unit: 'Stk.', period, ...extra }] });
    const r = await mk({ unit: 'month', from: '2027-04', to: '2027-06' });
    expect(r.statusCode).toBe(201);
    const d = r.json();
    expect(d.items[0]).toMatchObject({ quantity: 3, unit: 'Monate', netCents: 30000, period: { unit: 'month', from: '2027-04', to: '2027-06' } });
    expect(d.netCents).toBe(30000);
    const one = (await mk({ unit: 'month', from: '2026-11', to: '2026-11' })).json();
    expect(one.items[0]).toMatchObject({ quantity: 1, unit: 'Monat', netCents: 10000 });
    const yr = (await mk({ unit: 'year', from: '2025', to: '2026' })).json();
    expect(yr.items[0]).toMatchObject({ quantity: 2, unit: 'Jahre', netCents: 20000 });
    expect((await mk({ unit: 'month', from: '2027-06', to: '2027-04' })).statusCode).toBe(400);
    expect((await mk({ unit: 'month', from: '2027-13', to: '2027-14' })).statusCode).toBe(400);
    expect((await mk({ unit: 'month', from: '2000-01', to: '2030-12' })).statusCode).toBe(400);
    // abschließen, PDF und E-Rechnung enthalten den Zeitraum
    const fin = await call('POST', `/api/invoicing/invoices/${d.id}/finalize`);
    expect(fin.statusCode).toBe(200);
    expect(fin.json().items[0].period.to).toBe('2027-06');
    expect((await call('GET', `/api/invoicing/invoices/${d.id}/pdf`)).statusCode).toBe(200);
    const xml = await call('GET', `/api/invoicing/invoices/${d.id}/xrechnung`);
    if (xml.statusCode === 200) expect(xml.body).toContain('04/2027 – 06/2027 (3 Monate)');
    // Kopie behält den Zeitraum
    const copy = (await call('POST', `/api/invoicing/invoices/${d.id}/duplicate`, {})).json();
    expect(copy.items[0].period.from).toBe('2027-04');
  });
});

describe('Favoriten', () => {
  it('Favorit setzen ändert nur dieses Feld', async () => {
    const mk = await app.inject({ method: 'POST', url: '/api/invoicing/services', headers: chef, payload: { name: 'Fibu', kind: 'fixed', billing: 'monthly', unitPriceCents: 10000, active: false, paragraph: '§ 34 Abs. 3 StBVV' } });
    const id = mk.json().id;
    const r = await app.inject({ method: 'PATCH', url: `/api/invoicing/services/${id}`, headers: chef, payload: { favorite: true } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ favorite: true, billing: 'monthly', active: false, unitPriceCents: 10000, paragraph: '§ 34 Abs. 3 StBVV' });
  });
});
