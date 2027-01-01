import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { absences, timeEntries, users, workSchedules } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';
import { buildSheet } from '../src/lib/attendanceSheet.js';

let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, chef: Record<string, string>, ma: Record<string, string>, maId: string, otherId: string;
beforeAll(async () => {
  h = await createDb({ memory: true });
  const pw = await hashPassword('Test-Passwort-123!');
  const [c] = await h.db.insert(users).values({ email: 'chef@s.de', name: 'Chef', role: 'chef', employmentStart: '2026-01-01', passwordHash: pw }).returning();
  const [m] = await h.db.insert(users).values({ email: 'ma@s.de', name: 'Finn Muster', role: 'ma', employmentStart: '2026-01-01', passwordHash: pw }).returning();
  const [o] = await h.db.insert(users).values({ email: 'o@s.de', name: 'Olga Andere', role: 'ma', employmentStart: '2026-01-01', passwordHash: pw }).returning();
  maId = m!.id; otherId = o!.id;
  for (const u of [c!, m!, o!]) await h.db.insert(workSchedules).values({ userId: u.id, validFrom: '2026-01-01', weeklyHours: 40, workdays: '12345' });
  chef = { authorization: `Bearer ${(await createSession(h.db, c!.id)).token}` };
  ma = { authorization: `Bearer ${(await createSession(h.db, m!.id)).token}` };
  app = await buildApp(h.db); await app.ready();
  const t = (d: string, a: string, b: string) => ({ userId: maId, startedAt: new Date(`${d}T${a}:00+01:00`), endedAt: new Date(`${d}T${b}:00+01:00`) });
  await h.db.insert(timeEntries).values([t('2026-12-01', '08:00', '12:00'), t('2026-12-01', '12:30', '17:00'), t('2026-12-02', '09:00', '13:00'), t('2026-12-05', '10:00', '12:00')]);
  await h.db.insert(absences).values([
    { userId: maId, type: 'vacation', startDate: '2026-12-14', endDate: '2026-12-16', days: 3, status: 'approved' },
    { userId: maId, type: 'sick', startDate: '2026-12-10', endDate: '2026-12-10', days: 1, status: 'approved' },
  ]);
});
afterAll(async () => { await app.close(); await h.close(); });

describe('Anwesenheitsliste', () => {
  it('Tageswerte: Zeiten, Samstags-Arbeit, Urlaub, Krank, Feiertag', async () => {
    const s = await buildSheet(h.db, maId, '2026-12');
    expect(s.days).toHaveLength(31);
    const d1 = s.days[0]!;
    expect(d1.blocks).toEqual([{ from: '08:00', to: '12:00' }, { from: '12:30', to: '17:00' }]);
    expect(d1.ist).toBe(8.5); expect(d1.soll).toBe(8);
    expect(s.days[4]).toMatchObject({ weekday: 'Sa', ist: 2, soll: 0 }); // extra Tag: zählt als Plus
    expect(s.days[9]).toMatchObject({ kind: 'sick', soll: 0 });
    expect(s.days[13]).toMatchObject({ kind: 'vacation' }); expect(s.days[13]!.note).toContain('Urlaub');
    expect(s.days[24]!.note).toContain('Feiertag'); // 25.12.
    expect(s.vacation.month).toBe(3); expect(s.sick.month).toBe(1);
    // Summe stimmt mit dem Überstundenkonto überein
    expect(s.totals.ist).toBe(14.5);
    expect(s.endBalance).toBeCloseTo(s.previousBalance + s.totals.ist - s.totals.soll, 1);
  });
  it('PDF: Mitarbeiter nur für sich, Chef für alle', async () => {
    const own = await app.inject({ url: '/api/time/export/attendance?month=2026-12', headers: ma });
    expect(own.statusCode).toBe(200);
    expect(own.headers['content-type']).toBe('application/pdf');
    expect(own.headers['content-disposition']).toContain('Anwesenheitsliste_2026-12_Finn_Muster.pdf');
    expect(own.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    if (process.env.SAVE_PDF) writeFileSync(process.env.SAVE_PDF, own.rawPayload);
    expect((await app.inject({ url: `/api/time/export/attendance?month=2026-12&userId=${otherId}`, headers: ma })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/time/export/attendance?month=2026-12&userId=all', headers: ma })).statusCode).toBe(403);
    const all = await app.inject({ url: '/api/time/export/attendance?month=2026-12&userId=all', headers: chef });
    expect(all.statusCode).toBe(200);
    expect(all.headers['content-disposition']).toContain('Alle');
    expect((await app.inject({ url: `/api/time/export/attendance?month=2026-12&userId=${maId}`, headers: chef })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/time/export/attendance?month=2026-13', headers: ma })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/time/export/attendance?month=2026-12' })).statusCode).toBe(401);
  });
});
