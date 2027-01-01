import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Kunden ohne E-Mail: Papierrechnung (keine E-Rechnung), Versand an das Druck-Postfach */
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
const invoice = async (customerId: string) => {
  const d = (await call('POST', '/api/invoicing/invoices', { customerId, issueDate: '2026-12-15', items: [{ title: 'Beratung', unitPriceCents: 10000, taxRate: 19 }] })).json();
  return (await call('POST', `/api/invoicing/invoices/${d.id}/finalize`)).json();
};

describe('Papierrechnung (Kunde ohne E-Mail)', () => {
  it('Rechnung ohne E-Mail beim Kunden ist möglich: keine E-Rechnung, Zustellung „print“', async () => {
    const c = await customer({ name: 'Papier GmbH' });
    expect(c.email).toBe('');
    const inv = await invoice(c.id);
    expect(inv.status).toBe('open'); expect(inv.delivery).toBe('print');
    expect(inv.xmlAvailable).toBe(false); expect(inv.xrechnungAvailable).toBe(false);
    const pdf = await app.inject({ url: `/api/invoicing/invoices/${inv.id}/pdf`, headers: chef });
    expect(pdf.statusCode).toBe(200); expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });
  it('Kunde mit E-Mail: weiterhin E-Rechnung', async () => {
    const inv = await invoice((await customer({ name: 'Digital GmbH', email: 'a@digital.example' })).id);
    expect(inv.delivery).toBe('email'); expect(inv.xmlAvailable).toBe(true);
  });
  it('Schalter „E-Rechnung“ aus: auch mit E-Mail nur normales PDF', async () => {
    const s = (await call('GET', '/api/invoicing/settings')).json();
    s.workflow.eInvoice = false;
    expect((await call('PUT', '/api/invoicing/settings', s)).statusCode).toBe(200);
    const inv = await invoice((await customer({ name: 'Aus GmbH', email: 'a@aus.example' })).id);
    expect(inv.delivery).toBe('email'); expect(inv.xmlAvailable).toBe(false);
    s.workflow.eInvoice = true; await call('PUT', '/api/invoicing/settings', s);
  });
  it('Versand: Entwurf geht an das Druck-Postfach (Bitte ausdrucken und verschicken); ohne Postfach klare Meldung', async () => {
    const inv = await invoice((await customer({ name: 'Post GmbH', contact: 'Frau Post' })).id);
    const d1 = (await call('GET', `/api/invoicing/invoices/${inv.id}/mail-draft`)).json();
    expect(d1).toMatchObject({ delivery: 'print', to: '', printMailMissing: true });
    expect(d1.subject).toContain('Bitte ausdrucken und verschicken'); expect(d1.body).toContain('Post GmbH'); expect(d1.body).toContain('50667 Köln');
    const s = (await call('GET', '/api/invoicing/settings')).json();
    const no = await call('POST', `/api/invoicing/invoices/${inv.id}/send`, { subject: d1.subject, body: d1.body });
    expect(no.statusCode).toBe(400); expect(no.json().error).toContain('Ausdrucken');
    s.workflow.printMail = 'sekretariat@steuer-pause.example';
    await call('PUT', '/api/invoicing/settings', s);
    const d2 = (await call('GET', `/api/invoicing/invoices/${inv.id}/mail-draft`)).json();
    expect(d2).toMatchObject({ delivery: 'print', to: 'sekretariat@steuer-pause.example', printMailMissing: false });
    // eine fremde Adresse im Aufruf wird ignoriert; ohne Office-365-Zugang gibt es die bekannte Meldung
    const send = await call('POST', `/api/invoicing/invoices/${inv.id}/send`, { to: 'fremd@evil.example', subject: d2.subject, body: d2.body });
    expect(send.statusCode).toBe(400); expect(send.json().error).toContain('nicht eingerichtet');
  });
  it('Mahnung an Kunden ohne E-Mail: geht an das Druck-Postfach, nie an eine fremde Adresse', async () => {
    const inv = await invoice((await customer({ name: 'Mahn GmbH' })).id);
    const rem = await call('POST', `/api/invoicing/invoices/${inv.id}/reminders`, { issueDate: '2027-01-15', dueDate: '2027-01-29', feeCents: 0, interestCents: 0, note: '' });
    expect(rem.statusCode).toBeLessThan(300);
    const s = (await call('GET', '/api/invoicing/settings')).json();
    s.workflow.printMail = ''; await call('PUT', '/api/invoicing/settings', s);
    const a = await call('POST', `/api/invoicing/invoices/${inv.id}/reminders/1/send`, { to: 'fremd@evil.example' });
    expect(a.statusCode).toBe(400); expect(a.json().error).toContain('Ausdrucken');
    s.workflow.printMail = 'sekretariat@steuer-pause.example'; await call('PUT', '/api/invoicing/settings', s);
    const b = await call('POST', `/api/invoicing/invoices/${inv.id}/reminders/1/send`, { to: 'fremd@evil.example' });
    expect(b.statusCode).toBe(400); expect(b.json().error).toContain('nicht eingerichtet'); // Adresse ok, aber kein Office-365-Zugang im Test
  });
  it('ungültige E-Mail beim Kunden bleibt ein Fehler', async () => {
    const c = await customer({ name: 'Kaputt GmbH', email: 'keine-mail' });
    const r = await call('POST', '/api/invoicing/invoices', { customerId: c.id, issueDate: '2026-12-15', items: [] });
    expect(r.statusCode).toBe(400);
  });
});

describe('Kunde ohne Anschrift', () => {
  it('ohne E-Rechnung (Schalter aus) reicht der Name; mit E-Rechnung und E-Mail braucht es Straße, PLZ, Ort', async () => {
    const s = (await call('GET', '/api/invoicing/settings')).json();
    const mk = async (email: string) => { const c = (await call('POST', '/api/invoicing/customers', { name: `Ohne Anschrift ${email || 'x'}`, email })).json(); return (await call('GET', '/api/invoicing/customers')).json().find((x: { id: string }) => x.id === c.id) as { id: string; missing: string[] }; };
    const draft = (customerId: string) => call('POST', '/api/invoicing/invoices', { customerId, issueDate: '2026-12-15', items: [{ title: 'X', unitPriceCents: 10000, taxRate: 19 }] });
    s.workflow.eInvoice = false; await call('PUT', '/api/invoicing/settings', s);
    const a = await mk('a@ohne.example');
    expect(a.missing).toEqual([]);
    const r = await draft(a.id); expect(r.statusCode).toBe(201);
    expect((await call('POST', `/api/invoicing/invoices/${r.json().id}/finalize`)).statusCode).toBe(200);
    expect((await call('GET', `/api/invoicing/invoices/${r.json().id}/pdf`)).statusCode).toBe(200);
    s.workflow.eInvoice = true; await call('PUT', '/api/invoicing/settings', s);
    const b = await mk('b@ohne.example');
    expect(b.missing).toEqual(['Straße', 'PLZ', 'Ort']);
    expect((await draft(b.id)).statusCode).toBe(400);
    const c = await mk(''); // ohne E-Mail = Papierrechnung, keine E-Rechnung
    expect((await draft(c.id)).statusCode).toBe(201);
  });
  it('Logo in der Mitte wird gespeichert und die PDF entsteht', async () => {
    const s = (await call('GET', '/api/invoicing/settings')).json();
    s.design.logoAlign = 'center';
    s.design.logo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const put = await call('PUT', '/api/invoicing/settings', s);
    expect(put.statusCode).toBe(200); expect(put.json().design.logoAlign).toBe('center');
    const inv = await call('POST', '/api/invoicing/invoices', { customerId: (await call('POST', '/api/invoicing/customers', { name: 'Logo GmbH', street: 'W 1', zip: '1', city: 'K' })).json().id, issueDate: '2026-12-15', items: [{ title: 'X', unitPriceCents: 100, taxRate: 19 }] });
    expect((await call('GET', `/api/invoicing/invoices/${inv.json().id}/pdf`)).statusCode).toBe(200);
  });
});

describe('Fußzeile mit Registergericht und HRB', () => {
  it('erscheint im automatischen und im eigenen Fußzeilentext', async () => {
    const { footerColumnsForTest } = await import('../src/lib/invoicePdf.js');
    const s = (await call('GET', '/api/invoicing/settings')).json();
    s.company.registerCourt = 'Amtsgericht Charlottenburg'; s.company.registerNumber = 'HRB 123456 B';
    s.design.footerAuto = true;
    expect(footerColumnsForTest(s).join('\n')).toContain('Amtsgericht Charlottenburg, HRB 123456 B');
    s.design.footerAuto = false; s.design.footerTexts = ['{Firma}', 'USt-IdNr. {USt-IdNr}', '{IBAN}'];
    expect(footerColumnsForTest(s).join('\n')).toContain('Amtsgericht Charlottenburg, HRB 123456 B');
    s.design.footerTexts = ['{Firma}', '{Handelsregister}'];
    expect(footerColumnsForTest(s).join('\n').match(/HRB 123456 B/g)).toHaveLength(1);
  });
});
