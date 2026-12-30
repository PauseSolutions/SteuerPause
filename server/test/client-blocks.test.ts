import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Mandanten-Sperren je Rolle: unsichtbar, keine Zeitbuchung, keine Rechnungen, keine Rechnungsansicht */
let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, chef: Record<string, string>, ma: Record<string, string>;
const cl: Record<string, string> = {};
const cu: Record<string, string> = {};
const inv: Record<string, string> = {};
beforeAll(async () => {
  h = await createDb({ memory: true });
  const mk = async (email: string, role: 'chef' | 'ma', permissions: string[] | null = null) => (await h.db.insert(users).values({ email, name: email, role, permissions, employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning())[0]!;
  const c = await mk('chef@s.de', 'chef'); const m = await mk('ma@s.de', 'ma', ['invoices']);
  chef = { authorization: `Bearer ${(await createSession(h.db, c.id)).token}` };
  ma = { authorization: `Bearer ${(await createSession(h.db, m.id)).token}` };
  app = await buildApp(h.db); await app.ready();
  const s = await app.inject({ method: 'PUT', url: '/api/invoicing/settings', headers: chef, payload: { company: { name: 'Steuer-Pause GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna Beispiel', email: 'rechnung@steuer-pause.de', phone: '030 123456' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' } } });
  if (s.statusCode !== 200) throw new Error(s.body);
  for (const [n, name] of [['90001', 'Offen AG'], ['90002', 'Gesperrt AG']] as const) {
    cl[n] = (await app.inject({ method: 'POST', url: '/api/clients', headers: chef, payload: { name, number: n } })).json().id;
    const cr = await call('POST', '/api/invoicing/customers/from-client', { clientId: cl[n] }, chef);
    if (cr.statusCode >= 300) throw new Error(`customer: ${cr.body}`);
    cu[n] = cr.json().id;
    await app.inject({ method: 'PATCH', url: `/api/invoicing/customers/${cu[n]}`, headers: chef, payload: { street: 'Weg 2', zip: '50667', city: 'Köln' } });
    const dr = await call('POST', '/api/invoicing/invoices', { customerId: cu[n], issueDate: '2026-12-15', items: [{ title: 'Beratung', unitPriceCents: 10000, taxRate: 19 }] }, chef);
    if (dr.statusCode >= 300) throw new Error(`invoice: ${dr.body}`);
    const d = dr.json();
    const f = await call('POST', `/api/invoicing/invoices/${d.id}/finalize`, undefined, chef);
    if (f.statusCode !== 200) throw new Error(f.body);
    inv[n] = d.id;
  }
});
afterAll(async () => { await app.close(); await h.close(); });
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, headers = ma) => app.inject({ method, url, headers, payload: payload as never });
const block = (role: 'chef' | 'ma', add: string[], remove: string[] = []) => call('PUT', `/api/client-blocks/${role}`, { add, remove }, chef);
const clientNames = async (headers: Record<string, string>) => (await call('GET', '/api/clients?limit=100', undefined, headers)).json().items.map((c: { name: string }) => c.name);
const invoiceNumbers = async (headers: Record<string, string>) => (await call('GET', '/api/invoicing/invoices', undefined, headers)).json().map((i: { id: string }) => i.id);

describe.each([['ma', () => ma], ['chef', () => chef]] as const)('Sperrliste der Rolle %s', (role, who) => {
  it('gesperrter Mandant: unsichtbar, keine Zeit, keine Rechnung, keine Rechnungsansicht', async () => {
    const hd = who();
    expect(await clientNames(hd)).toContain('Gesperrt AG');
    expect((await block(role, [cl['90002']!])).statusCode).toBe(200);

    expect(await clientNames(hd)).toEqual(expect.arrayContaining(['Offen AG']));
    expect(await clientNames(hd)).not.toContain('Gesperrt AG');
    expect((await call('GET', `/api/clients/${cl['90002']}/services`, undefined, hd)).statusCode).toBe(404);
    expect((await call('POST', '/api/time/entries', { clientId: cl['90002'], serviceId: '00000000-0000-4000-8000-000000000000', description: 'x', startedAt: '2026-06-01T08:00:00Z', endedAt: '2026-06-01T09:00:00Z' }, hd)).statusCode).toBe(404);

    // keine Rechnung erstellen
    expect((await call('POST', '/api/invoicing/invoices', { customerId: cu['90002'], issueDate: '2026-12-15', items: [] }, hd)).statusCode).toBe(404);
    expect((await call('POST', '/api/invoicing/customers/from-client', { clientId: cl['90002'] }, hd)).statusCode).toBe(404);
    // keine vorhandenen Rechnungen sehen
    expect(await invoiceNumbers(hd)).toContain(inv['90001']);
    expect(await invoiceNumbers(hd)).not.toContain(inv['90002']);
    for (const url of [`/api/invoicing/invoices/${inv['90002']}`, `/api/invoicing/invoices/${inv['90002']}/pdf`, `/api/invoicing/invoices/${inv['90002']}/reminders`]) { const r = await call('GET', url, undefined, hd); expect([url, r.statusCode]).toEqual([url, 404]); }
    expect((await call('GET', `/api/invoicing/invoices/${inv['90001']}`, undefined, hd)).statusCode).toBe(200);
    const kunden = (await call('GET', '/api/invoicing/customers', undefined, hd)).json().map((c: { id: string }) => c.id);
    expect(kunden).toContain(cu['90001']); expect(kunden).not.toContain(cu['90002']);
    // Dokumentenablage (nur Chef)
    if (role === 'chef') {
      const docs = (await call('GET', '/api/dms/documents', undefined, hd)).json().documents.map((d: { id: string }) => d.id);
      expect(docs).toContain(inv['90001']); expect(docs).not.toContain(inv['90002']);
      expect((await call('GET', `/api/dms/documents/invoice/${inv['90002']}/download`, undefined, hd)).statusCode).toBe(404);
    }
    // die andere Rolle ist davon nicht betroffen
    const other = role === 'ma' ? chef : ma;
    expect(await invoiceNumbers(other)).toContain(inv['90002']);

    // Sperre aufheben: alles wieder da
    await block(role, [], [cl['90002']!]);
    expect(await clientNames(hd)).toContain('Gesperrt AG');
    expect(await invoiceNumbers(hd)).toContain(inv['90002']);
  });
});

describe('Nummernbereiche', () => {
  it('Bereich sperrt auch später neu dazukommende Mandanten, nur für diese Rolle; ungültige Bereiche werden abgelehnt', async () => {
    expect((await call('PUT', '/api/client-blocks/ma', { addRanges: [{ from: 90005, to: 90002 }] }, chef)).statusCode).toBe(400);
    expect((await call('PUT', '/api/client-blocks/ma', { addRanges: [{ from: 90002, to: 90005 }] }, chef)).statusCode).toBe(200);
    const late = (await call('POST', '/api/clients', { name: 'Später AG', number: '90004' }, chef)).json().id;
    const text = (await call('POST', '/api/clients', { name: 'Text AG', number: 'A-90003' }, chef)).json().id;
    const names = await clientNames(ma);
    expect(names).toContain('Offen AG'); expect(names).toContain('Text AG'); // außerhalb bzw. nicht numerisch
    expect(names).not.toContain('Gesperrt AG'); expect(names).not.toContain('Später AG');
    expect(await clientNames(chef)).toContain('Später AG');
    expect((await call('GET', `/api/invoicing/invoices/${inv['90002']}`, undefined, ma)).statusCode).toBe(404);
    expect((await call('GET', `/api/invoicing/invoices/${inv['90002']}`, undefined, chef)).statusCode).toBe(200);
    const list = (await call('GET', '/api/client-blocks', undefined, chef)).json();
    expect(list.ranges.ma).toEqual([{ from: 90002, to: 90005, clients: 2 }]); expect(list.ranges.chef).toEqual([]);
    const found = (await call('GET', '/api/client-blocks/search?q=Gesperrt', undefined, chef)).json();
    expect(found[0]).toMatchObject({ ma: false, maRange: true, chefRange: false });
    await call('PUT', '/api/client-blocks/ma', { removeRanges: [{ from: 90002, to: 90005 }] }, chef);
    expect(await clientNames(ma)).toContain('Gesperrt AG');
    void late; void text;
  });
});

describe('Verwaltung der Sperren', () => {
  it('nur die Teamleitung; Liste und Suche zeigen den Status je Rolle', async () => {
    expect((await call('PUT', '/api/client-blocks/ma', { add: [cl['90002']] }, ma)).statusCode).toBe(403);
    await block('ma', [cl['90002']!]);
    const list = (await call('GET', '/api/client-blocks', undefined, chef)).json();
    expect(list.ma.map((c: { number: string }) => c.number)).toEqual(['90002']); expect(list.chef).toEqual([]);
    const found = (await call('GET', '/api/client-blocks/search?q=Gesperrt', undefined, chef)).json();
    expect(found).toEqual([expect.objectContaining({ number: '90002', ma: true, chef: false })]);
    await block('ma', [], [cl['90002']!]);
  });
});
