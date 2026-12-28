import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/* Simulierter Microsoft-Graph-Server: Anmeldung + sendMail */
const sent: { sender: string; message: any }[] = [];
function startFake(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url!, 'http://x');
    const send = (status: number, body?: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
    if (req.method === 'POST' && /\/oauth2\/v2\.0\/token$/.test(url.pathname)) return send(200, { access_token: 'tok-1', expires_in: 3600 });
    const m = url.pathname.match(/^\/v1\.0\/users\/([^/]+)\/sendMail$/);
    if (!m || req.method !== 'POST') return send(404, { error: { code: 'NotFound', message: 'unknown' } });
    const sender = decodeURIComponent(m[1]!);
    if (sender === 'forbidden@firma.de') return send(403, { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } });
    sent.push({ sender, message: JSON.parse(raw).message });
    return send(202);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })));
}

let fake: Awaited<ReturnType<typeof startFake>>;
let app: any;
let handle: any;
let idle: () => Promise<void>;
const cookies = new Map<string, string>();
async function login(email: string, password = 'passwort-12345') {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  if (res.statusCode !== 200) return null;
  return { cookie: (res.headers['set-cookie'] as string).split(';')[0]! };
}
const as = async (email: string) => { if (!cookies.has(email)) cookies.set(email, (await login(email))!.cookie); return { cookie: cookies.get(email)! }; };
const chef = () => as('chef@t.de');
const ma = () => as('ma@t.de');
const put = (headers: object, payload: object) => app.inject({ method: 'PUT', url: '/api/integrations/notifications', headers, payload });
const to = () => sent.flatMap((s) => s.message.toRecipients.map((r: any) => r.emailAddress.address));
const MON = '2027-02-01';

beforeAll(async () => {
  fake = await startFake();
  process.env.GRAPH_BASE_URL = `${fake.url}/v1.0`;
  process.env.LOGIN_BASE_URL = fake.url;
  const { buildApp } = await import('../src/app.js');
  const { createDb } = await import('../src/db/index.js');
  const { users, vacationEntitlements } = await import('../src/db/schema.js');
  const { hashPassword } = await import('../src/lib/auth.js');
  idle = (await import('../src/lib/mail.js')).mailIdle;
  handle = await createDb({ memory: true });
  const pw = await hashPassword('passwort-12345');
  const rows = await handle.db.insert(users).values([
    { email: 'chef@t.de', name: 'Chefin', role: 'chef', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
    { email: 'chef2@t.de', name: 'Chef Zwei', role: 'chef', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
    { email: 'ma@t.de', name: 'Mia Mitarbeiterin', role: 'ma', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
  ]).returning();
  await handle.db.insert(vacationEntitlements).values(rows.map((u: { id: string }) => ({ userId: u.id, year: 2027, days: 30 })));
  app = await buildApp(handle.db);
});
afterAll(async () => { await idle(); await app.close(); await handle.close(); fake.close(); });

describe('Benachrichtigungen: Einstellungen', () => {
  it('nur Chef; Standard an; Passwort-vergessen immer an; Prüfung der Eingaben', async () => {
    expect((await app.inject({ url: '/api/integrations/notifications', headers: await ma() })).statusCode).toBe(403);
    const v = (await app.inject({ url: '/api/integrations/notifications', headers: await chef() })).json();
    expect(v).toMatchObject({ notifyNewRequest: true, notifyDecision: true, notifyPasswordReset: true, ready: false, mailSender: '' });
    expect((await put(await chef(), { mailSender: 'keine-mail' })).statusCode).toBe(400);
    expect((await put(await chef(), { appUrl: 'ftp://x' })).statusCode).toBe(400);
    const ok = (await put(await chef(), { appUrl: 'https://portal.firma.de/', mailSender: 'hr@firma.de' })).json();
    expect(ok).toMatchObject({ appUrl: 'https://portal.firma.de', mailSender: 'hr@firma.de', notifyPasswordReset: true });
    // „notifyPasswordReset“ lässt sich nicht abschalten (wird ignoriert)
    expect((await put(await chef(), { notifyPasswordReset: false })).json().notifyPasswordReset).toBe(true);
    // Die Mail-Einstellungen stehen nicht in /settings (das auch Mitarbeiter lesen)
    expect(Object.keys((await app.inject({ url: '/api/settings', headers: await ma() })).json())).not.toContain('mailSender');
  });

  it('Testmail: erst nach Einrichtung der Zugangsdaten; Fehler werden verständlich gemeldet', async () => {
    const run = async () => (await app.inject({ method: 'POST', url: '/api/integrations/notifications/test', headers: await chef() })).json();
    expect((await run()).ok).toBe(false); // Zugangsdaten fehlen noch
    await app.inject({ method: 'PUT', url: '/api/integrations/m365', headers: await chef(), payload: { enabled: false, tenantId: 't', clientId: 'c', clientSecret: 's', mailbox: 'abw@firma.de' } });
    expect((await app.inject({ url: '/api/integrations/notifications', headers: await chef() })).json().ready).toBe(true);
    expect(await run()).toMatchObject({ ok: true });
    expect(sent.at(-1)).toMatchObject({ sender: 'hr@firma.de' });
    expect(to().at(-1)).toBe('chef@t.de');
    await put(await chef(), { mailSender: 'forbidden@firma.de' });
    const bad = await run();
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/Mail\.Send/);
    expect((await app.inject({ url: '/api/integrations/notifications', headers: await chef() })).json().lastError).toMatch(/Mail\.Send/);
    await put(await chef(), { mailSender: 'hr@firma.de' });
    await run();
  });
});

describe('Benachrichtigungen: Anträge', () => {
  it('neuer Antrag → alle Teamleitungen (nicht der Antragsteller); ausschaltbar; Einträge der Leitung lösen nichts aus', async () => {
    sent.length = 0;
    const r = await app.inject({ method: 'POST', url: '/api/absences', headers: await ma(), payload: { type: 'vacation', startDate: MON, endDate: '2027-02-02' } });
    expect(r.statusCode).toBe(201);
    await idle();
    expect(to().sort()).toEqual(['chef2@t.de', 'chef@t.de']);
    expect(sent[0]!.message.subject).toMatch(/Neuer Antrag: Mia Mitarbeiterin – Urlaub/);
    expect(sent[0]!.message.body.content).toContain('https://portal.firma.de/genehmigungen');
    expect(sent[0]!.message.body.content).toContain('cid:logo'); // Logo eingebettet
    expect(sent[0]!.message.attachments[0]).toMatchObject({ contentId: 'logo', isInline: true, contentType: 'image/png' });
    expect(sent[0]!.message.body.content).not.toMatch(/keine antwort|no-reply/i);

    sent.length = 0;
    await put(await chef(), { notifyNewRequest: false });
    await app.inject({ method: 'POST', url: '/api/absences', headers: await ma(), payload: { type: 'vacation', startDate: '2027-02-08', endDate: '2027-02-08' } });
    await idle();
    expect(sent).toHaveLength(0);
    await put(await chef(), { notifyNewRequest: true });

    // Krankmeldung und Einträge der Leitung brauchen keine Entscheidung → keine Mail
    await app.inject({ method: 'POST', url: '/api/absences', headers: await ma(), payload: { type: 'sick', startDate: '2027-03-01', endDate: '2027-03-01' } });
    await idle();
    expect(sent).toHaveLength(0);
  });

  it('Entscheidung → Mitarbeiter bekommt Mail (genehmigt/abgelehnt mit Begründung); ausschaltbar', async () => {
    const list = (await app.inject({ url: '/api/absences?all=true&status=pending', headers: await chef() })).json();
    const [a, b] = list as { id: string }[];
    sent.length = 0;
    await app.inject({ method: 'POST', url: `/api/absences/${a!.id}/decision`, headers: await chef(), payload: { approve: true } });
    await idle();
    expect(to()).toEqual(['ma@t.de']);
    expect(sent[0]!.message.subject).toMatch(/genehmigt/);

    sent.length = 0;
    await put(await chef(), { notifyDecision: false });
    await app.inject({ method: 'POST', url: `/api/absences/${b!.id}/decision`, headers: await chef(), payload: { approve: false, note: 'Zu viel los' } });
    await idle();
    expect(sent).toHaveLength(0);
    await put(await chef(), { notifyDecision: true });
  });
});

describe('Passwort vergessen', () => {
  const forgot = (email: string) => app.inject({ method: 'POST', url: '/api/auth/forgot', payload: { email } });
  const tokenFromMail = () => sent.at(-1)!.message.body.content.match(/token=([A-Za-z0-9_-]+)/)![1] as string;

  it('immer gleiche Antwort; Mail nur für bestehende aktive Konten; funktioniert auch bei ausgeschalteten Benachrichtigungen', async () => {
    await put(await chef(), { notifyNewRequest: false, notifyDecision: false });
    sent.length = 0;
    const unknown = await forgot('niemand@t.de');
    const known = await forgot('ma@t.de');
    expect(unknown.json()).toEqual(known.json());
    await idle();
    expect(to()).toEqual(['ma@t.de']);
    expect(sent[0]!.message.subject).toMatch(/Passwort/);
    expect(sent[0]!.message.body.content).toMatch(/https:\/\/portal\.firma\.de\/passwort-zuruecksetzen\?token=/);
  });

  it('Link setzt das Passwort, nur einmal gültig, beendet Sitzungen; zu kurzes Passwort und falscher Link werden abgelehnt', async () => {
    const token = tokenFromMail();
    const old = await ma();
    const reset = (t: string, password: string) => app.inject({ method: 'POST', url: '/api/auth/reset', payload: { token: t, password } });
    expect((await reset(token, 'kurz')).statusCode).toBe(400);
    expect((await reset('x'.repeat(43), 'neues-passwort-123')).json()).toMatchObject({ code: 'invalid_token' });
    expect((await reset(token, 'neues-passwort-123')).statusCode).toBe(200);
    expect((await reset(token, 'noch-ein-passwort-1')).statusCode).toBe(400); // schon benutzt
    expect((await app.inject({ url: '/api/auth/me', headers: old })).statusCode).toBe(401); // alte Sitzung beendet
    expect(await login('ma@t.de')).toBeNull();
    expect(await login('ma@t.de', 'neues-passwort-123')).not.toBeNull();
  });

  it('inaktive Konten bekommen keine Mail; höchstens ein Link pro Minute', async () => {
    sent.length = 0;
    await forgot('chef2@t.de');
    await forgot('chef2@t.de');
    await idle();
    expect(to()).toEqual(['chef2@t.de']); // zweiter Versuch innerhalb einer Minute: keine zweite Mail
    const { users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await handle.db.update(users).set({ active: false }).where(eq(users.email, 'chef@t.de'));
    sent.length = 0;
    await forgot('chef@t.de');
    await idle();
    expect(sent).toHaveLength(0);
  });
});

describe('Aktivierung und Passwort durch die Teamleitung', () => {
  beforeAll(async () => {
    cookies.clear();
    const { users } = await import('../src/db/schema.js'); const { hashPassword } = await import('../src/lib/auth.js'); const { eq, inArray } = await import('drizzle-orm');
    await handle.db.update(users).set({ passwordHash: await hashPassword('passwort-12345'), mustChangePassword: false, active: true }).where(inArray(users.email, ['chef@t.de', 'ma@t.de']));
    void eq;
  });
  const base = { name: 'Neu Person', role: 'ma', state: null, employmentStart: '2027-01-01', employmentEnd: null, openingOvertimeHours: 0, weeklyHours: 40, vacationDays: 30, workdays: '12345' };
  it('Neuer Mitarbeiter ohne Passwort: Aktivierungs-Mail, Link setzt das Passwort, danach Anmeldung', async () => {
    sent.length = 0;
    const h = await chef();
    expect((await app.inject({ method: 'POST', url: '/api/users', headers: h, payload: { ...base, email: 'neu@t.de' } })).statusCode).toBe(400); // weder Passwort noch Aktivierung
    const r = await app.inject({ method: 'POST', url: '/api/users', headers: h, payload: { ...base, email: 'neu@t.de', sendActivation: true } });
    expect(r.statusCode).toBe(201);
    await idle();
    expect(to()).toEqual(['neu@t.de']);
    const mail = sent[0]!.message;
    expect(mail.subject).toMatch(/freigeschaltet/);
    const token = /token=([\w-]+)/.exec(mail.body.content)![1]!;
    expect(await login('neu@t.de')).toBeNull(); // ohne Aktivierung keine Anmeldung
    expect((await app.inject({ method: 'POST', url: '/api/auth/reset', payload: { token, password: 'mein-neues-passwort' } })).statusCode).toBe(200);
    expect(await login('neu@t.de', 'mein-neues-passwort')).not.toBeNull();
    expect((await app.inject({ method: 'POST', url: '/api/auth/reset', payload: { token, password: 'nochmal-ein-passwort' } })).statusCode).toBe(400); // Link nur einmal
  });
  it('Aktivierungs-Mail erneut senden: nur Chef, nur aktive Konten, alter Link wird ungültig', async () => {
    const id = (await app.inject({ url: '/api/users', headers: await chef() })).json().find((u: { email: string }) => u.email === 'ma@t.de').id;
    expect((await app.inject({ method: 'POST', url: `/api/users/${id}/activation`, headers: await ma() })).statusCode).toBe(403);
    sent.length = 0;
    expect((await app.inject({ method: 'POST', url: `/api/users/${id}/activation`, headers: await chef() })).statusCode).toBe(200);
    await app.inject({ method: 'POST', url: `/api/users/${id}/activation`, headers: await chef() });
    await idle();
    expect(sent).toHaveLength(2);
    const t = (m: any) => /token=([\w-]+)/.exec(m.message.body.content)![1]!;
    expect((await app.inject({ method: 'POST', url: '/api/auth/reset', payload: { token: t(sent[0]), password: 'altes-link-passwort' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/auth/reset', payload: { token: t(sent[1]), password: 'passwort-12345' } })).statusCode).toBe(200); // zurück auf das Test-Passwort
    cookies.delete('ma@t.de');
  });
  it('Chef setzt Passwort: Mitarbeiter bekommt Hinweis-Mail ohne Passwort, muss es ändern, alte Sitzungen enden', async () => {
    const id = (await app.inject({ url: '/api/users', headers: await chef() })).json().find((u: { email: string }) => u.email === 'ma@t.de').id;
    const oldSession = await ma();
    sent.length = 0;
    expect((await app.inject({ method: 'PATCH', url: `/api/users/${id}`, headers: await chef(), payload: { password: 'vom-chef-gesetzt-1' } })).statusCode).toBe(200);
    await idle();
    expect(to()).toEqual(['ma@t.de']);
    expect(sent[0]!.message.subject).toMatch(/Passwort wurde geändert/);
    expect(JSON.stringify(sent[0]!.message)).not.toContain('vom-chef-gesetzt-1');
    expect((await app.inject({ url: '/api/auth/me', headers: oldSession })).statusCode).toBe(401);
    const l = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'ma@t.de', password: 'vom-chef-gesetzt-1' } });
    expect(l.json().mustChangePassword).toBe(true);
    // Chef ändert nur sein eigenes Passwort: keine Mail, keine Änderungspflicht
    sent.length = 0;
    const cid = (await app.inject({ url: '/api/users', headers: await chef() })).json().find((u: { email: string }) => u.email === 'chef@t.de').id;
    await app.inject({ method: 'PATCH', url: `/api/users/${cid}`, headers: await chef(), payload: { password: 'passwort-12345' } });
    await idle();
    expect(sent).toHaveLength(0);
    await app.inject({ method: 'PATCH', url: `/api/users/${id}`, headers: await chef(), payload: { password: 'passwort-12345' } });
    cookies.delete('ma@t.de'); cookies.delete('chef@t.de');
  });
});
