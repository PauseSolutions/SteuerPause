import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/* Eigene Datei, weil die Konfiguration (Rate-Limit, Origin-Check) beim Laden gelesen wird; vitest.config setzt das Limit sonst auf „unbegrenzt“ */
let app: any;
let handle: any;
let annaToken = '';

beforeAll(async () => {
  process.env.LOGIN_RATE_MAX = '10';
  process.env.ORIGIN_CHECK = 'on';
  const { buildApp } = await import('../src/app.js');
  const { createDb } = await import('../src/db/index.js');
  const { users } = await import('../src/db/schema.js');
  const { createSession, hashPassword } = await import('../src/lib/auth.js');
  handle = await createDb({ memory: true });
  const [anna] = await handle.db.insert(users).values({ email: 'anna@r.de', name: 'Anna', role: 'ma', state: 'BY', employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning();
  annaToken = (await createSession(handle.db, anna!.id)).token;
  app = await buildApp(handle.db);
  await app.ready();
});
afterAll(async () => { await app.close(); await handle.close(); });

describe('Brute-Force-Schutz', () => {
  it('gefälschtes X-Forwarded-For umgeht die IP-Begrenzung nicht', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) {
      // ein echter Proxy hängt die tatsächliche Client-IP hinten an; vorn kann der Angreifer beliebig fälschen
      const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.9` }, payload: { email: `n${i}@r.de`, password: 'x' } });
      codes.push(r.statusCode);
    }
    expect(codes).toContain(429);
  });
  it('Passwort ändern ist begrenzt (Raten des aktuellen Passworts mit gestohlener Sitzung)', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) codes.push((await app.inject({ method: 'POST', url: '/api/auth/password', headers: { authorization: `Bearer ${annaToken}`, 'x-forwarded-for': '198.51.100.7' }, payload: { current: 'falsch', next: 'neues-passwort-123' } })).statusCode);
    expect(codes).toContain(429);
  });
});

describe('Origin-Prüfung (CSRF)', () => {
  it('schreibende Anfrage von fremder Seite wird abgelehnt, eigene und App-Anfragen nicht', async () => {
    const evil = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { origin: 'https://evil.example', host: 'beta.steuer-pause.de' } });
    expect(evil.statusCode).toBe(403);
    const own = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { origin: 'https://beta.steuer-pause.de', host: 'beta.steuer-pause.de' } });
    expect(own.statusCode).toBe(200);
    const app_ = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { host: 'beta.steuer-pause.de' } });
    expect(app_.statusCode).toBe(200);
  });
});
