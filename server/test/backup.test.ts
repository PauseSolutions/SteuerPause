import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { createDb, type DbHandle } from '../src/db/index.js';
import { apiKeys, clients, clientServices, m365Integration, users, workSchedules } from '../src/db/schema.js';
import { createSession, hashPassword } from '../src/lib/auth.js';
import { encryptSecret } from '../src/lib/crypto.js';

/* Umzug zwischen Installationen: Quelle (beta) → Ziel (lokal) */
type App = Awaited<ReturnType<typeof buildApp>>;
let src: DbHandle, dst: DbHandle, srcApp: App, dstApp: App;
let srcAuth: Record<string, string>, dstAuth: Record<string, string>;

beforeAll(async () => {
  src = await createDb({ memory: true }); dst = await createDb({ memory: true });
  const pw = await hashPassword('quelle-passwort-1');
  const [chef, anna] = await src.db.insert(users).values([
    { email: 'chef@s.de', name: 'Chef', role: 'chef', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
    { email: 'anna@s.de', name: 'Anna', role: 'ma', state: 'NW', employmentStart: '2026-02-01', passwordHash: pw, permissions: ['boards'] },
  ]).returning();
  await src.db.insert(workSchedules).values({ userId: anna!.id, validFrom: '2026-02-01', weeklyHours: 20, workdays: '23' });
  const [c] = await src.db.insert(clients).values({ name: 'Müller GmbH', number: '10001', ownerId: anna!.id, city: 'Köln' }).returning();
  await src.db.insert(clientServices).values({ clientId: c!.id, name: 'Buchhaltung' });
  await src.db.insert(apiKeys).values({ name: 'n8n', keyHash: 'h'.repeat(64), prefix: 'spk_abc', createdBy: chef!.id });
  await src.db.insert(m365Integration).values({ id: 1, enabled: true, tenantId: 't', clientId: 'c', mailbox: 'm@x.de', clientSecretEnc: encryptSecret('geheim-123') });
  // Ziel: nur ein Admin
  const [dchef] = await dst.db.insert(users).values({ email: 'admin@example.com', name: 'Admin', role: 'chef', employmentStart: '2026-01-01', passwordHash: await hashPassword('ziel-passwort-12') }).returning();
  srcAuth = { authorization: `Bearer ${(await createSession(src.db, chef!.id)).token}` };
  dstAuth = { authorization: `Bearer ${(await createSession(dst.db, dchef!.id)).token}` };
  srcApp = await buildApp(src.db); dstApp = await buildApp(dst.db);
  await srcApp.ready(); await dstApp.ready();
});
afterAll(async () => { await srcApp.close(); await dstApp.close(); await src.close(); await dst.close(); });

const post = (a: App, h: Record<string, string>, url: string, payload: unknown) => a.inject({ method: 'POST', url, headers: h, payload: payload as never });

describe('Export', () => {
  it('Zugänge ohne Passwort werden abgelehnt', async () => {
    const r = await post(srcApp, srcAuth, '/api/backup/export', { sections: ['credentials'] });
    expect(r.statusCode).toBe(400); expect(r.json().code).toBe('passphrase_required');
  });
  it('nur Personen und Stammdaten: unverschlüsselt, ohne Passwort-Hashes', async () => {
    const r = await post(srcApp, srcAuth, '/api/backup/export', { sections: ['persons', 'masterdata'] });
    expect(r.statusCode).toBe(200);
    expect(r.json().encrypted).toBe(false);
    expect(r.body).not.toContain('passwordHash'); expect(r.body).not.toContain('keyHash');
  });
  it('Mitarbeiter und API-Schlüssel dürfen nicht exportieren', async () => {
    const anna = (await src.db.select().from(users).where(eq(users.email, 'anna@s.de')))[0]!;
    const h = { authorization: `Bearer ${(await createSession(src.db, anna.id)).token}` };
    expect((await post(srcApp, h, '/api/backup/export', { sections: ['persons'] })).statusCode).toBe(403);
    expect((await post(srcApp, {}, '/api/backup/export', { sections: ['persons'] })).statusCode).toBe(401);
  });
});

describe('Import', () => {
  let file: unknown;
  it('verschlüsselte Datei: falsches Passwort wird abgelehnt', async () => {
    const e = await post(srcApp, srcAuth, '/api/backup/export', { sections: ['persons', 'credentials', 'masterdata', 'm365'], passphrase: 'ein-langes-passwort' });
    file = e.json();
    expect(e.body).not.toContain('geheim-123'); expect(e.body).not.toContain('anna@s.de');
    const bad = await post(dstApp, dstAuth, '/api/backup/inspect', { file, passphrase: 'falsch-falsch-falsch' });
    expect(bad.statusCode).toBe(400); expect(bad.json().code).toBe('wrong_passphrase');
    const none = await post(dstApp, dstAuth, '/api/backup/inspect', { file });
    expect(none.json().code).toBe('passphrase_required');
  });
  it('Probelauf ändert nichts', async () => {
    const r = await post(dstApp, dstAuth, '/api/backup/import', { file, passphrase: 'ein-langes-passwort', sections: ['persons', 'masterdata'], dryRun: true });
    expect(r.statusCode).toBe(200);
    expect(r.json().sections.persons.created).toBe(2); // Chef + Anna
    expect((await dst.db.select().from(users)).length).toBe(1);
    expect((await dst.db.select().from(clients).where(eq(clients.number, '10001'))).length).toBe(0);
  });
  it('nur gewählte Bereiche werden eingespielt (Personen + Stammdaten, ohne Zugänge/M365)', async () => {
    const r = await post(dstApp, dstAuth, '/api/backup/import', { file, passphrase: 'ein-langes-passwort', sections: ['persons', 'masterdata'], dryRun: false });
    expect(r.statusCode).toBe(200);
    const us = await dst.db.select().from(users);
    expect(us.map((u) => u.email).sort()).toEqual(['admin@example.com', 'anna@s.de', 'chef@s.de']);
    const anna = us.find((u) => u.email === 'anna@s.de')!;
    expect(anna.mustChangePassword).toBe(true); // kein übernommenes Passwort
    expect(anna.permissions).toEqual(['boards']);
    expect((await dst.db.select().from(workSchedules).where(eq(workSchedules.userId, anna.id)))[0]?.workdays).toBe('23');
    const [c] = await dst.db.select().from(clients).where(eq(clients.number, '10001'));
    expect(c?.ownerId).toBe(anna.id); // Zuordnung über E-Mail, nicht über die alte ID
    expect((await dst.db.select().from(clientServices).where(eq(clientServices.clientId, c!.id))).map((s) => s.name)).toEqual(['Buchhaltung']);
    expect((await dst.db.select().from(apiKeys)).length).toBe(0);
    expect((await dst.db.select().from(m365Integration)).length).toBe(0);
  });
  it('zweiter Import (Zusammenführen) legt nichts doppelt an', async () => {
    const r = await post(dstApp, dstAuth, '/api/backup/import', { file, passphrase: 'ein-langes-passwort', sections: ['persons', 'masterdata'], dryRun: false });
    expect(r.json().sections.persons).toMatchObject({ created: 0, skipped: 2 });
    expect((await dst.db.select().from(clients).where(eq(clients.name, 'Müller GmbH'))).length).toBe(1);
    expect((await dst.db.select().from(clients).where(eq(clients.kind, 'internal'))).length).toBe(1);
  });
  it('Zugänge: Passwort der Quelle gilt, Abmelden der Alt-Sitzungen, API-Schlüssel', async () => {
    const r = await post(dstApp, dstAuth, '/api/backup/import', { file, passphrase: 'ein-langes-passwort', sections: ['credentials'], mode: 'overwrite', dryRun: false });
    expect(r.statusCode).toBe(200);
    const login = await dstApp.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'anna@s.de', password: 'quelle-passwort-1' } });
    expect(login.statusCode).toBe(200);
    expect((await dst.db.select().from(apiKeys)).length).toBe(1);
  });
  it('Office 365: Secret wird mit dem Schlüssel des Ziels neu verschlüsselt, Abgleich bleibt aus', async () => {
    const r = await post(dstApp, dstAuth, '/api/backup/import', { file, passphrase: 'ein-langes-passwort', sections: ['m365'], dryRun: false });
    expect(r.statusCode).toBe(200); expect(r.json().notes.join(' ')).toContain('AUS');
    const [m] = await dst.db.select().from(m365Integration);
    expect(m?.enabled).toBe(false); expect(m?.clientSecretEnc).toMatch(/^v1:/); expect(m?.mailbox).toBe('m@x.de');
  });
  it('Bereich, der nicht in der Datei ist, wird abgelehnt; kaputte Datei ebenfalls', async () => {
    const e = (await post(srcApp, srcAuth, '/api/backup/export', { sections: ['persons'] })).json();
    expect((await post(dstApp, dstAuth, '/api/backup/import', { file: e, sections: ['masterdata'] })).statusCode).toBe(400);
    expect((await post(dstApp, dstAuth, '/api/backup/import', { file: { foo: 1 }, sections: ['persons'] })).json().code).toBe('invalid_file');
  });
});
