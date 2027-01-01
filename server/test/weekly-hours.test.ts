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
