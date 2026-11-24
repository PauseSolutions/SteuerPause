import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { users, vacationEntitlements } from '../src/db/schema.js';
import { hashPassword } from '../src/lib/auth.js';

let handle: DbHandle;
let app: Awaited<ReturnType<typeof buildApp>>;

// Sessions cachen – der Login-Endpunkt ist auf 10 Versuche/Minute begrenzt
const sessionCache = new Map<string, { res: Awaited<ReturnType<typeof app.inject>>; headers: { cookie: string } }>();
async function login(email: string, password = 'passwort-12345') {
  const hit = sessionCache.get(`${email}:${password}`);
  if (hit) return hit;
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  const cookie = res.headers['set-cookie'] as string | undefined;
  const out = { res, headers: { cookie: cookie?.split(';')[0] ?? '' } };
  if (res.statusCode === 200) sessionCache.set(`${email}:${password}`, out);
  return out;
}

beforeAll(async () => {
  handle = await createDb({ memory: true });
  const pw = await hashPassword('passwort-12345');
  const rows = await handle.db
    .insert(users)
    .values([
      { email: 'admin@t.de', name: 'Admin', role: 'admin', state: 'NW', passwordHash: pw },
      { email: 'chef@t.de', name: 'Chefin', role: 'manager', state: 'BY', passwordHash: pw },
      { email: 'emp@t.de', name: 'Mitarbeiter', role: 'employee', state: 'BY', passwordHash: pw },
    ])
    .returning();
  await handle.db.insert(vacationEntitlements).values(rows.map((u) => ({ userId: u.id, year: 2027, days: 30 })));
  app = await buildApp(handle.db);
});
afterAll(async () => {
  await app.close();
  await handle.close();
});

describe('Auth', () => {
  it('lehnt falsche Zugangsdaten ab und schützt die API', async () => {
    expect((await login('emp@t.de', 'falsch')).res.statusCode).toBe(401);
    expect((await app.inject({ url: '/api/users' })).statusCode).toBe(401);
    const { res, headers } = await login('emp@t.de');
    expect(res.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', headers })).json().email).toBe('emp@t.de');
  });

  it('Mitarbeiter dürfen keine Kunden anlegen', async () => {
    const { headers } = await login('emp@t.de');
    const res = await app.inject({ method: 'POST', url: '/api/customers', headers, payload: { name: 'X' } });
    expect(res.statusCode).toBe(403);
  });
});

describe('Zeiterfassung & Stundensätze', () => {
  it('löst Sätze auf (Mitarbeiter > Projekt > Kunde) und rechnet Berichte', async () => {
    const admin = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;
    const empId = (await app.inject({ url: '/api/auth/me', headers: emp })).json().id;

    const cust = (await app.inject({ method: 'POST', url: '/api/customers', headers: admin, payload: { name: 'Kunde', hourlyRateCents: 8000 } })).json();
    const p1 = (await app.inject({ method: 'POST', url: '/api/projects', headers: admin, payload: { customerId: cust.id, name: 'P1' } })).json();
    const p2 = (await app.inject({ method: 'POST', url: '/api/projects', headers: admin, payload: { customerId: cust.id, name: 'P2', hourlyRateCents: 10000 } })).json();
    await app.inject({ method: 'PUT', url: `/api/projects/${p2.id}/rates/${empId}`, headers: admin, payload: { rateCents: 12000 } });

    const mk = (projectId: string) =>
      app.inject({
        method: 'POST',
        url: '/api/time/entries',
        headers: emp,
        payload: { projectId, startedAt: '2027-03-01T08:00:00Z', endedAt: '2027-03-01T10:00:00Z', description: 'Test' },
      });
    expect((await mk(p1.id)).json().rateCents).toBe(8000);
    expect((await mk(p2.id)).json().rateCents).toBe(12000);

    const bad = await app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { projectId: p1.id, startedAt: '2027-03-01T10:00:00Z', endedAt: '2027-03-01T09:00:00Z' } });
    expect(bad.statusCode).toBe(400);

    const rep = (await app.inject({ url: '/api/reports/summary?from=2027-03-01&to=2027-03-31&groupBy=customer', headers: admin })).json();
    expect(rep.totals.hours).toBe(4);
    expect(rep.totals.revenueCents).toBe(2 * 8000 + 2 * 12000);

    // Mitarbeiter sehen keine Umsätze
    const own = (await app.inject({ url: '/api/reports/summary?from=2027-03-01&to=2027-03-31', headers: emp })).json();
    expect(own.totals.revenueCents).toBe(0);
  });

  it('Timer: nur einer gleichzeitig', async () => {
    const emp = (await login('emp@t.de')).headers;
    const projects = (await app.inject({ url: '/api/projects', headers: emp })).json();
    const start = await app.inject({ method: 'POST', url: '/api/time/start', headers: emp, payload: { projectId: projects[0].id } });
    expect(start.statusCode).toBe(201);
    const again = await app.inject({ method: 'POST', url: '/api/time/start', headers: emp, payload: { projectId: projects[0].id } });
    expect(again.statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/time/stop', headers: emp })).statusCode).toBe(200);
  });
});

describe('Urlaub', () => {
  it('Antrag → Saldo → Genehmigung; Feiertage nach Bundesland', async () => {
    const emp = (await login('emp@t.de')).headers; // Bayern
    // Mo 2027-01-04 – Fr 2027-01-08: 6.1. (Drei Könige) ist in BY Feiertag → 4 Tage
    const res = await app.inject({ method: 'POST', url: '/api/absences', headers: emp, payload: { type: 'vacation', startDate: '2027-01-04', endDate: '2027-01-08' } });
    expect(res.statusCode).toBe(201);
    const a = res.json();
    expect(a.days).toBe(4);
    expect(a.status).toBe('pending');

    let bal = (await app.inject({ url: '/api/absences/balance?year=2027', headers: emp })).json();
    expect(bal.pending).toBe(4);
    expect(bal.remaining).toBe(26);

    // Überschneidung
    const dup = await app.inject({ method: 'POST', url: '/api/absences', headers: emp, payload: { startDate: '2027-01-05', endDate: '2027-01-05' } });
    expect(dup.statusCode).toBe(409);

    // Mitarbeiter darf nicht genehmigen
    expect((await app.inject({ method: 'POST', url: `/api/absences/${a.id}/decision`, headers: emp, payload: { approve: true } })).statusCode).toBe(403);

    const mgr = (await login('chef@t.de')).headers;
    const ok = await app.inject({ method: 'POST', url: `/api/absences/${a.id}/decision`, headers: mgr, payload: { approve: true } });
    expect(ok.json().status).toBe('approved');
    bal = (await app.inject({ url: '/api/absences/balance?year=2027', headers: emp })).json();
    expect(bal.taken).toBe(4);
    expect((await app.inject({ method: 'POST', url: `/api/absences/${a.id}/decision`, headers: mgr, payload: { approve: false } })).statusCode).toBe(409);
  });

  it('lehnt zu wenig Resturlaub, Jahreswechsel und halbe Tage über mehrere Tage ab', async () => {
    const emp = (await login('emp@t.de')).headers;
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/absences', headers: emp, payload });
    expect((await post({ startDate: '2027-02-01', endDate: '2027-04-30' })).statusCode).toBe(400); // > Rest
    expect((await post({ startDate: '2027-12-30', endDate: '2028-01-05' })).statusCode).toBe(400);
    expect((await post({ startDate: '2027-02-01', endDate: '2027-02-02', halfDay: true })).statusCode).toBe(400);
    expect((await post({ startDate: '2027-02-06', endDate: '2027-02-07' })).statusCode).toBe(400); // Wochenende
    const half = await post({ startDate: '2027-02-01', endDate: '2027-02-01', halfDay: true });
    expect(half.json().days).toBe(0.5);
  });

  it('Vorschau: halfDay=false im Query-String ist wirklich false', async () => {
    const emp = (await login('emp@t.de')).headers;
    const get = (h: string) => app.inject({ url: `/api/absences/preview?from=2027-02-02&to=2027-02-02&halfDay=${h}`, headers: emp }).then((r) => r.json().days);
    expect(await get('false')).toBe(1);
    expect(await get('true')).toBe(0.5);
  });

  it('Soll/Ist-Saldo berücksichtigt Feiertage und Urlaub', async () => {
    const emp = (await login('emp@t.de')).headers;
    const b = (await app.inject({ url: '/api/reports/balance?year=2027&month=1', headers: emp })).json();
    // Jan 2027 BY: 21 Werktage − 1.1. (Fr) − 6.1. (Mi) = 19; Urlaub 4 Tage genehmigt
    expect(b.workingDays).toBe(19);
    expect(b.absenceDays).toBe(4);
    expect(b.targetHours).toBe((19 - 4) * 8);
  });
});
