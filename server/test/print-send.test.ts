import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/* Rechnung an Kunden ohne E-Mail: wirklich per (simuliertem) Microsoft Graph ans Druck-Postfach */
const sent: { sender: string; message: { subject: string; body: { content: string }; toRecipients: { emailAddress: { address: string } }[]; bccRecipients?: { emailAddress: { address: string } }[]; attachments: { name: string }[] } }[] = [];
let fake: { url: string; close: () => void };
let app: Awaited<ReturnType<typeof import('../src/app.js').buildApp>>, handle: { close: () => Promise<void> }, chef: Record<string, string>;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: chef, payload: payload as never });

beforeAll(async () => {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const url = new URL(req.url!, 'http://x');
    const send = (st: number, b?: unknown) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(b === undefined ? '' : JSON.stringify(b)); };
    if (/\/oauth2\/v2\.0\/token$/.test(url.pathname)) return send(200, { access_token: 't', expires_in: 3600 });
    const m = url.pathname.match(/^\/v1\.0\/users\/([^/]+)\/sendMail$/);
    if (!m) return send(404, {});
    sent.push({ sender: decodeURIComponent(m[1]!), message: JSON.parse(Buffer.concat(chunks).toString()).message });
    return send(202);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  fake = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
  process.env.GRAPH_BASE_URL = `${fake.url}/v1.0`; process.env.LOGIN_BASE_URL = fake.url;
  const { buildApp } = await import('../src/app.js');
  const { createDb } = await import('../src/db/index.js');
  const { users } = await import('../src/db/schema.js');
  const { createSession, hashPassword } = await import('../src/lib/auth.js');
  const h = await createDb({ memory: true }); handle = h;
  const [c] = await h.db.insert(users).values({ email: 'chef@s.de', name: 'Chef', role: 'chef', employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning();
  chef = { authorization: `Bearer ${(await createSession(h.db, c!.id)).token}` };
  app = await buildApp(h.db); await app.ready();
  expect((await call('PUT', '/api/integrations/m365', { enabled: false, tenantId: 't', clientId: 'c', clientSecret: 'geheim-geheim', mailbox: 'abw@firma.de' })).statusCode).toBeLessThan(300);
  const put = await call('PUT', '/api/integrations/notifications', { mailSender: 'rechnung@firma.de', appUrl: 'https://portal.example' });
  expect(put.statusCode).toBeLessThan(300);
  const st = await call('PUT', '/api/invoicing/settings', { company: { name: 'Steuer-Pause GmbH', street: 'Weg 1', zip: '50667', city: 'Köln', vatId: 'DE123456789', email: 'k@s.de', phone: '1', contactName: 'A', managingDirector: 'A' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001', bankName: 'Bank', holder: 'S' }, workflow: { printMail: 'druck@firma.de' } });
  expect(st.statusCode).toBe(200);
});
afterAll(async () => { await app.close(); await handle.close(); fake.close(); });

const invoiceFor = async (customer: object) => {
  const cu = (await call('POST', '/api/invoicing/customers', { street: 'Weg 2', zip: '50667', city: 'Köln', ...customer })).json();
  const d = (await call('POST', '/api/invoicing/invoices', { customerId: cu.id, issueDate: '2027-01-15', items: [{ title: 'Beratung', unitPriceCents: 10000, taxRate: 19 }] })).json();
  return (await call('POST', `/api/invoicing/invoices/${d.id}/finalize`)).json();
};

describe('Papierrechnung wird ans Druck-Postfach gesendet', () => {
  it('beim Freigeben automatisch, mit PDF im Anhang', async () => {
    sent.length = 0;
    const inv = await invoiceFor({ name: 'Ohne Mail GmbH' });
    expect(inv.delivery).toBe('print');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message.toRecipients[0]!.emailAddress.address).toBe('druck@firma.de');
    expect(sent[0]!.message.subject).toContain('Bitte ausdrucken und verschicken');
    expect(sent[0]!.message.attachments.some((a) => /^Rechnung_.*\.pdf$/.test(a.name))).toBe(true);
    const ev = (await call('GET', `/api/invoicing/invoices/${inv.id}`)).json();
    expect(ev.sentTo).toBe('druck@firma.de');
  });
  it('Kunde mit E-Mail: nichts automatisch; Schalter aus: auch nichts; manuelles Senden klappt', async () => {
    sent.length = 0;
    await invoiceFor({ name: 'Mit Mail GmbH', email: 'a@kunde.example' });
    expect(sent).toHaveLength(0);
    const s = (await call('GET', '/api/invoicing/settings')).json(); s.workflow.autoPrintMail = false; await call('PUT', '/api/invoicing/settings', s);
    const inv = await invoiceFor({ name: 'Manuell GmbH' });
    expect(sent).toHaveLength(0);
    const d = (await call('GET', `/api/invoicing/invoices/${inv.id}/mail-draft`)).json();
    const r = await call('POST', `/api/invoicing/invoices/${inv.id}/send`, { subject: d.subject, body: d.body });
    expect(r.statusCode).toBe(200);
    expect(sent).toHaveLength(1); expect(sent[0]!.message.toRecipients[0]!.emailAddress.address).toBe('druck@firma.de');
  });
});

describe('Blindkopie', () => {
  it('jede Rechnungs-Mail geht zusätzlich per BCC an die Archiv-Adresse', async () => {
    const s = (await call('GET', '/api/invoicing/settings')).json(); s.workflow.bccMail = 'archiv@firma.de'; s.workflow.autoPrintMail = true;
    expect((await call('PUT', '/api/invoicing/settings', s)).statusCode).toBe(200);
    sent.length = 0;
    await invoiceFor({ name: 'Bcc Papier GmbH' }); // automatische Papier-Mail
    expect(sent[0]!.message.bccRecipients?.map((r) => r.emailAddress.address)).toEqual(['archiv@firma.de']);
    const inv = await invoiceFor({ name: 'Bcc Digital GmbH', email: 'k@kunde.example' });
    const d = (await call('GET', `/api/invoicing/invoices/${inv.id}/mail-draft`)).json();
    sent.length = 0;
    expect((await call('POST', `/api/invoicing/invoices/${inv.id}/send`, { to: 'k@kunde.example', subject: d.subject, body: d.body })).statusCode).toBe(200);
    expect(sent[0]!.message.toRecipients[0]!.emailAddress.address).toBe('k@kunde.example');
    expect(sent[0]!.message.bccRecipients?.map((r) => r.emailAddress.address)).toEqual(['archiv@firma.de']);
    s.workflow.bccMail = ''; await call('PUT', '/api/invoicing/settings', s); sent.length = 0;
    await call('POST', `/api/invoicing/invoices/${inv.id}/send`, { to: 'k@kunde.example', subject: d.subject, body: d.body });
    expect(sent[0]!.message.bccRecipients).toBeUndefined();
    s.workflow.bccMail = 'kein-mail'; expect((await call('PUT', '/api/invoicing/settings', s)).statusCode).toBe(400);
  });
});
