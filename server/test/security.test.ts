import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Angriffs-Regressionstests: fremde Daten, Rechte-Eskalation, CSRF, Brute-Force */
let handle: DbHandle;
let app: Awaited<ReturnType<typeof buildApp>>;
let ids: { chef: string; anna: string; bert: string };
const auth: Record<string, { authorization: string }> = {};

beforeAll(async () => {
  handle = await createDb({ memory: true });
  const pw = await hashPassword('passwort-12345');
  const rows = await handle.db
    .insert(users)
    .values([
      { email: 'chef@s.de', name: 'Chef', role: 'chef', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
      { email: 'anna@s.de', name: 'Anna', role: 'ma', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
      { email: 'bert@s.de', name: 'Bert', role: 'ma', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
    ])
    .returning();
  ids = { chef: rows[0]!.id, anna: rows[1]!.id, bert: rows[2]!.id };
  for (const [k, id] of Object.entries(ids)) auth[k] = { authorization: `Bearer ${(await createSession(handle.db, id)).token}` };
  app = await buildApp(handle.db);
  await app.ready();
});
afterAll(async () => { await app.close(); await handle.close(); });

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, who?: string, payload?: unknown) =>
  app.inject({ method, url, headers: who ? auth[who] : {}, payload: payload as never });

describe('Zugriff auf fremde Daten (Mitarbeiter gegen Mitarbeiter)', () => {
  it.each([
    ['Zeiten', `/api/time/entries?userId=${'{bert}'}&from=2020-01-01&to=2030-01-01`],
    ['Überstunden', `/api/reports/overtime?userId={bert}`],
    ['Urlaubskonto', `/api/absences/balance?userId={bert}&year=2026`],
    ['Urlaubsvorschau', `/api/absences/preview?userId={bert}&from=2026-03-02&to=2026-03-03`],
    ['Arbeitszeitmodelle', `/api/users/{bert}/schedules`],
    ['Urlaubsansprüche', `/api/users/{bert}/entitlements`],
  ])('%s einer anderen Person: 403', async (_n, url) => {
    expect((await call('GET', url.replace('{bert}', ids.bert), 'anna')).statusCode).toBe(403);
  });
  it('Benutzerliste: Kollegen nur mit Namen (keine E-Mail, kein Überstundensaldo)', async () => {
    const list = (await call('GET', '/api/users', 'anna')).json() as Record<string, unknown>[];
    const bert = list.find((u) => u.id === ids.bert)!;
    expect(Object.keys(bert).sort()).toEqual(['active', 'archived', 'id', 'name']);
  });
  it('Berichte: Mitarbeiter sehen nur sich selbst, auch mit userId-Parameter', async () => {
    const r = await call('GET', `/api/reports/summary?from=2020-01-01&to=2030-01-01&groupBy=user&userId=${ids.bert}`, 'anna');
    expect(r.statusCode).toBe(200);
    expect((r.json() as { groups: { key: string }[] }).groups.every((g) => g.key === ids.anna)).toBe(true);
  });
  it('fremde Sitzung löschen: 404', async () => {
    const s = (await call('GET', '/api/auth/sessions', 'bert')).json() as { id: string }[];
    expect((await call('DELETE', `/api/auth/sessions/${s[0]!.id}`, 'anna')).statusCode).toBe(404);
  });
});

describe('Rechte-Eskalation', () => {
  it('Mitarbeiter kann weder Rolle, Rechte, Einstellungen noch API-Schlüssel ändern', async () => {
    for (const [m, u, p] of [
      ['PATCH', `/api/users/${ids.anna}`, { role: 'chef' }],
      ['PUT', `/api/users/${ids.anna}/permissions`, { permissions: ['invoices'] }],
      ['PUT', '/api/settings', { companyName: 'Hacked' }],
      ['POST', '/api/api-keys', { name: 'x' }],
      ['POST', `/api/users/${ids.bert}/activation`, {}],
      ['GET', '/api/dms/documents', undefined],
      ['GET', '/api/invoicing/invoices', undefined],
    ] as const) expect((await call(m, u, 'anna', p)).statusCode, `${m} ${u}`).toBe(403);
  });
  it('Rolle lässt sich über das eigene Passwort-Formular nicht einschmuggeln', async () => {
    await call('POST', '/api/auth/password', 'bert', { current: 'passwort-12345', next: 'neues-passwort-123', role: 'chef' });
    const me = (await call('GET', '/api/auth/me', 'bert')).json() as { role: string };
    expect(me.role).toBe('ma');
  });
  it('ohne Anmeldung: Datenrouten liefern 401, Fantasie-Token ebenfalls', async () => {
    expect((await call('GET', '/api/users')).statusCode).toBe(401);
    const r = await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: 'Bearer spk_erfunden' } });
    expect(r.statusCode).toBe(401);
    const r2 = await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: 'Bearer nichtgueltig' } });
    expect(r2.statusCode).toBe(401);
  });
});

describe('Sitzungs-Cookie', () => {
  const login = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/auth/login', headers, payload: { email: 'anna@s.de', password: 'passwort-12345' } });
  it('über http (z. B. http://IP:3000) ohne Secure, sonst würde der Browser es verwerfen und man bliebe abgemeldet', async () => {
    const r = await login({});
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['set-cookie'])).not.toMatch(/secure/i);
  });
  it('hinter einem HTTPS-Proxy mit Secure, HttpOnly und SameSite', async () => {
    const r = await login({ 'x-forwarded-proto': 'https' });
    const c = String(r.headers['set-cookie']);
    expect(c).toMatch(/Secure/i);
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Lax/i);
  });
});

describe('CSRF, Eingabe, Header', () => {
  it('Formular-/Text-Posts (typische CSRF-Angriffe) werden nicht als JSON akzeptiert', async () => {
    const form = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'email=a@s.de&password=x' });
    expect(form.statusCode).toBe(415);
  });
  it('keine CORS-Freigabe für fremde Seiten; Sicherheits-Header gesetzt', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/health', headers: { origin: 'https://evil.example' } });
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(String(r.headers['content-security-policy'])).toContain("default-src 'self'");
    // Sonst bleibt die Seite beim Aufruf über http://IP:3000 leer (der Browser lädt alle Skripte per https nach)
    expect(String(r.headers['content-security-policy'])).not.toContain('upgrade-insecure-requests');
  });
  it('API-Antworten werden nicht gecacht', async () => {
    expect((await call('GET', '/api/auth/me', 'anna')).headers['cache-control']).toBe('no-store');
    expect((await call('GET', '/api/health')).headers['cache-control']).toBe('no-store');
  });
  it('SQL-Zeichen in Suche und Anmeldung bleiben harmlos', async () => {
    expect((await call('GET', `/api/clients?q=${encodeURIComponent("%' OR '1'='1")}`, 'anna')).statusCode).toBe(200);
    expect((await call('POST', '/api/auth/login', undefined, { email: "' OR 1=1 --@x.de", password: 'x' })).statusCode).toBe(400);
  });
  it('leere Einstellungen speichern ist kein Serverfehler mehr', async () => {
    expect((await call('PUT', '/api/settings', 'chef', {})).statusCode).toBe(200);
  });
});

