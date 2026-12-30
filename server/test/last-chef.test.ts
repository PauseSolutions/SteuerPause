import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { users } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';

/* Es bleibt immer mindestens ein aktiver Chef; sonst darf jeder Chef (auch den Administrator, auch sich selbst) löschen */
let h: DbHandle, app: Awaited<ReturnType<typeof buildApp>>;
const ids: Record<string, string> = {}; const hd: Record<string, Record<string, string>> = {};
beforeAll(async () => {
  h = await createDb({ memory: true });
  for (const [k, e] of [['admin', 'admin@s.de'], ['lena', 'lena@s.de']] as const) {
    const [u] = await h.db.insert(users).values({ email: e, name: k, role: 'chef', employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning();
    ids[k] = u!.id; hd[k] = { authorization: `Bearer ${(await createSession(h.db, u!.id)).token}` };
  }
  app = await buildApp(h.db); await app.ready();
});
afterAll(async () => { await app.close(); await h.close(); });
const call = (method: 'PATCH' | 'DELETE', who: string, target: string, payload?: unknown) => app.inject({ method, url: `/api/users/${ids[target]}`, headers: hd[who], payload: payload as never });

describe('Immer ein Chef', () => {
  it('Administrator lässt sich löschen, solange ein anderer Chef da ist – der letzte nicht', async () => {
    expect((await call('PATCH', 'lena', 'admin', { role: 'ma' })).statusCode).toBe(200); // Rolle ändern: Lena bleibt Chef
    expect((await call('PATCH', 'lena', 'admin', { role: 'chef' })).statusCode).toBe(200);
    expect((await call('DELETE', 'lena', 'admin')).statusCode).toBe(200); // Administrator gelöscht
    const r = await call('DELETE', 'lena', 'lena'); // Lena ist jetzt der einzige Chef
    expect(r.statusCode).toBe(409); expect(r.json().code).toBe('last_chef');
    for (const payload of [{ role: 'ma' }, { active: false }, { archived: true }]) expect((await call('PATCH', 'lena', 'lena', payload)).statusCode).toBe(409);
    expect((await call('PATCH', 'lena', 'lena', { name: 'Lena Neu' })).statusCode).toBe(200); // sonst bearbeiten geht
  });
  it('ein Chef darf sich selbst löschen, wenn ein anderer aktiver Chef bleibt', async () => {
    const [n] = await h.db.insert(users).values({ email: 'neu@s.de', name: 'neu', role: 'chef', employmentStart: '2026-01-01', passwordHash: await hashPassword('passwort-12345') }).returning();
    ids.neu = n!.id; hd.neu = { authorization: `Bearer ${(await createSession(h.db, n!.id)).token}` };
    expect((await call('DELETE', 'neu', 'neu')).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', headers: hd.neu })).statusCode).toBe(401); // Sitzung weg
  });
});
