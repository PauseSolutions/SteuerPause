import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, chef: Record<string, string>;
beforeAll(async () => {
  h = await createDb({ memory: true });
  const [c] = await h.db.insert(users).values({ email: 'chef@s.de', name: 'Chef', role: 'chef', employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning();
  chef = { authorization: `Bearer ${(await createSession(h.db, c!.id)).token}` };
  app = await buildApp(h.db); await app.ready();
});
afterAll(async () => { await app.close(); await h.close(); });

it('Wochenarbeitszeit mit Nachkommastellen (37,75) ist speicherbar', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'm@s.de', name: 'Teilzeit', role: 'ma', state: 'NW', employmentStart: '2026-01-05', weeklyHours: 37.75, vacationDays: 30, password: 'startpasswort-1' } });
  expect(r.statusCode).toBe(201);
  expect(r.json().weeklyHours).toBe(37.75);
  const p = await app.inject({ method: 'PATCH', url: `/api/users/${r.json().id}`, headers: chef, payload: { schedules: [{ validFrom: '2026-01-05', weeklyHours: 37.75, workdays: '12345' }] } });
  expect(p.statusCode).toBe(200);
  expect(p.json().weeklyHours).toBe(37.75);
});

it('Überstundenkonto rechnet erst ab dem eingestellten Datum (Einführung): davor keine Minusstunden', async () => {
  const { computeOvertime } = await import('../src/lib/overtime.js');
  const { settings } = await import('../src/db/schema.js');
  const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'o@s.de', name: 'Ohne Zeiten', role: 'ma', state: 'NW', employmentStart: '2026-01-05', weeklyHours: 40, vacationDays: 30, password: 'startpasswort-1' } })).json();
  const before = await computeOvertime(h.db, u.id, '2027-01-20');
  expect(before.months[0]!.month).toBe('2026-01'); expect(before.balanceHours).toBeLessThan(-1000); // ohne Einstellung: Soll seit Eintritt
  const put = await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { ...((await app.inject({ url: '/api/settings', headers: chef })).json() as object), overtimeStart: '2027-01-01' } });
  expect(put.statusCode).toBe(200); expect(put.json().overtimeStart).toBe('2027-01-01');
  const after = await computeOvertime(h.db, u.id, '2027-01-20');
  expect(after.months.map((m) => m.month)).toEqual(['2027-01']);
  expect(after.months[0]!.targetHours).toBeGreaterThan(0); expect(after.months[0]!.targetHours).toBe(104); // 13 Arbeitstage (4.–20.1.) × 8 h
  await h.db.update(settings).set({ overtimeStart: null });
});
