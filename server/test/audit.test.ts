import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { users, workSchedules } from '../src/db/schema.js';
import { hashPassword } from '../src/lib/auth.js';

let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>, chef: Record<string, string>, ma: Record<string, string>, maId: string;
const pw = 'passwort-12345';
async function login(email: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: pw } });
  return { cookie: (r.headers['set-cookie'] as string).split(';')[0]! };
}
beforeAll(async () => {
  h = await createDb({ memory: true });
  const hash = await hashPassword(pw);
  const [c] = await h.db.insert(users).values({ email: 'chef@s.de', name: 'Chefin Test', role: 'chef', employmentStart: '2026-01-01', passwordHash: hash }).returning();
  const [m] = await h.db.insert(users).values({ email: 'ma@s.de', name: 'Finn Muster', role: 'ma', employmentStart: '2026-01-01', passwordHash: hash }).returning();
  maId = m!.id;
  for (const u of [c!, m!]) await h.db.insert(workSchedules).values({ userId: u.id, validFrom: '2026-01-01', weeklyHours: 40, workdays: '12345' });
  app = await buildApp(h.db); await app.ready();
  chef = await login('chef@s.de'); ma = await login('ma@s.de');
});
afterAll(async () => { await app.close(); await h.close(); });
const audit = async (qs = '') => (await app.inject({ url: `/api/admin/audit${qs}`, headers: chef })).json() as { total: number; items: { summary: string; actorName: string; targetUserName: string; details: Record<string, unknown> | null; entity: string }[]; entities: string[] };

describe('Aktivitätsprotokoll', () => {
  it('nur Chefs dürfen lesen', async () => {
    expect((await app.inject({ url: '/api/admin/audit', headers: ma })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/admin/audit' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/admin/audit', headers: chef })).statusCode).toBe(200);
  });
  it('erfasst Anmeldung, Zeitbuchung, Änderung, Löschen, Stammdaten, Einstellungen, Abwesenheit – mit Wer, Was, Wann', async () => {
    const fail = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'ma@s.de', password: 'falsch-falsch-1' } });
    expect(fail.statusCode).toBeGreaterThanOrEqual(400);
    // Zeit buchen (Mitarbeiter), ändern, Chef bucht für Mitarbeiter, löschen
    const cl = (await app.inject({ url: '/api/clients', headers: ma })).json();
    const internal = (cl.items ?? cl).find((c: { kind: string }) => c.kind === 'internal');
    const svc = (await app.inject({ url: `/api/clients/${internal.id}/services`, headers: ma })).json()[0];
    const day = new Date().toISOString().slice(0, 10);
    const mk = (headers: object, extra: object = {}) => app.inject({ method: 'POST', url: '/api/time/entries', headers: headers as never, payload: { startedAt: `${day}T06:00:00Z`, endedAt: `${day}T08:00:00Z`, clientId: internal.id, serviceId: svc.id, ...extra } });
    const e1 = await mk(ma); expect(e1.statusCode).toBe(201);
    const id = (e1.json().entries?.[0] ?? e1.json()[0] ?? e1.json()).id as string;
    const up = await app.inject({ method: 'PATCH', url: `/api/time/entries/${id}`, headers: ma, payload: { description: 'neu geschrieben' } });
    expect(up.statusCode).toBe(200);
    const forMa = await mk(chef, { userId: maId, startedAt: `${day}T09:00:00Z`, endedAt: `${day}T10:00:00Z` }); expect(forMa.statusCode).toBe(201);
    expect((await app.inject({ method: 'DELETE', url: `/api/time/entries/${id}`, headers: ma })).statusCode).toBeLessThan(300);
    expect((await app.inject({ method: 'PATCH', url: `/api/users/${maId}`, headers: chef, payload: { name: 'Finn Neuer Name' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { futureDaysLimit: 5 } })).statusCode).toBe(200);
    const ab = await app.inject({ method: 'POST', url: '/api/absences', headers: ma, payload: { type: 'sick', startDate: '2027-03-01', endDate: '2027-03-02', halfDay: false } });
    expect(ab.statusCode, ab.body).toBeLessThan(300);
    await new Promise((r) => setTimeout(r, 200)); // Protokoll wird nach der Antwort geschrieben

    const a = await audit();
    const texts = a.items.map((i) => i.summary);
    expect(texts.some((t) => t.startsWith('Anmeldung fehlgeschlagen'))).toBe(true);
    expect(texts.some((t) => t.startsWith('Zeitbuchung angelegt'))).toBe(true);
    const changed = a.items.find((i) => i.summary.includes('Zeitbuchung geändert'))!;
    expect(changed.actorName).toBe('Finn Muster');
    expect(JSON.stringify(changed.details)).toContain('neu geschrieben');
    expect(a.items.find((i) => i.summary.includes('für Finn'))?.actorName).toBe('Chefin Test'); // Chef bucht für Mitarbeiter
    expect(texts.some((t) => t.startsWith('Zeitbuchung gelöscht'))).toBe(true);
    const stamm = a.items.find((i) => i.entity === 'Mitarbeiter')!;
    expect(stamm.summary).toContain('geändert: name'); expect(JSON.stringify(stamm.details)).toContain('Finn Neuer Name');
    expect(texts.some((t) => t.startsWith('Einstellungen geändert'))).toBe(true);
    expect(texts.some((t) => t.startsWith('Abwesenheit angelegt'))).toBe(true);
    expect(JSON.stringify(a.items)).not.toMatch(/passwort-12345|falsch-falsch-1/); // keine Passwörter im Protokoll
    // Filter: Mitarbeiter, Datum, Bereich, Text
    const byUser = await audit(`?userId=${maId}`);
    expect(byUser.items.length).toBeGreaterThan(3); expect(byUser.items.every((i) => i.actorName === 'Finn Muster' || i.targetUserName.startsWith('Finn') || i.targetUserName === '')).toBe(true);
    const today = new Date().toISOString().slice(0, 10);
    expect((await audit(`?from=${today}&to=${today}`)).total).toBeGreaterThan(5);
    expect((await audit('?from=2000-01-01&to=2000-01-02')).total).toBe(0);
    expect((await audit('?entity=Abwesenheit')).items.every((i) => i.entity === 'Abwesenheit')).toBe(true);
    expect((await audit('?q=Einstellungen')).total).toBeGreaterThan(0);
    expect(a.entities).toContain('Zeitbuchung');
  });
  it('Lesen wird nicht protokolliert', async () => {
    const n = (await audit()).total; await audit(); await app.inject({ url: '/api/time/entries?from=2026-01-01&to=2026-12-31', headers: ma });
    await new Promise((r) => setTimeout(r, 100));
    expect((await audit()).total).toBe(n);
  });
});
