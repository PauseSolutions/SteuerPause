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
      { email: 'admin@t.de', name: 'Admin', role: 'chef', state: 'NW', employmentStart: '2026-01-01', passwordHash: pw },
      { email: 'chef@t.de', name: 'Chefin', role: 'chef', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
      { email: 'emp@t.de', name: 'Mitarbeiter', role: 'ma', state: 'BY', employmentStart: '2026-01-01', passwordHash: pw },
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

  it('Mitarbeiter dürfen keine Projekte anlegen', async () => {
    const { headers } = await login('emp@t.de');
    const res = await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: 'X' } });
    expect(res.statusCode).toBe(403);
  });

  it('Kunden, Stundensätze und Umsatz gibt es nicht mehr', async () => {
    const { headers } = await login('admin@t.de');
    expect((await app.inject({ method: 'POST', url: '/api/customers', headers, payload: { name: 'X' } })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/customers', headers })).statusCode).toBe(404);
  });
});

describe('Projekte & Zeiterfassung', () => {
  it('Projekt ist optional; Berichte rechnen Stunden ohne Geld', async () => {
    const admin = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;

    const p1 = (await app.inject({ method: 'POST', url: '/api/projects', headers: admin, payload: { name: 'Jahresabschlüsse' } })).json();
    const p2 = (await app.inject({ method: 'POST', url: '/api/projects', headers: admin, payload: { name: 'Lohn & Gehalt' } })).json();
    expect(p1.name).toBe('Jahresabschlüsse');
    expect((await app.inject({ method: 'POST', url: '/api/projects', headers: admin, payload: { name: 'jahresabschlüsse' } })).statusCode).toBe(409); // Name schon vergeben

    const mk = (payload: object) => app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { startedAt: '2027-03-01T08:00:00Z', endedAt: '2027-03-01T10:00:00Z', description: 'Test', ...payload } });
    const withP = await mk({ projectId: p1.id });
    expect(withP.statusCode).toBe(201);
    expect(withP.json().projectId).toBe(p1.id);
    expect((await mk({ projectId: p2.id })).statusCode).toBe(201);
    const none = await mk({}); // ohne Projekt
    expect(none.statusCode).toBe(201);
    expect(none.json().projectId).toBeNull();
    expect((await mk({ projectId: null })).json().projectId).toBeNull();
    expect(JSON.stringify(withP.json())).not.toMatch(/rate|revenue|customer/i);

    const bad = await app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { projectId: p1.id, startedAt: '2027-03-01T10:00:00Z', endedAt: '2027-03-01T09:00:00Z' } });
    expect(bad.statusCode).toBe(400);

    // Bericht nach Projekt inkl. „Ohne Projekt“; Summe nur Stunden
    const rep = (await app.inject({ url: '/api/reports/summary?from=2027-03-01&to=2027-03-31&groupBy=project', headers: admin })).json();
    expect(rep.totals).toEqual({ hours: 8 });
    const byName = Object.fromEntries(rep.groups.map((g: { label: string; hours: number }) => [g.label, g.hours]));
    expect(byName).toEqual({ 'Jahresabschlüsse': 2, 'Lohn & Gehalt': 2, 'Ohne Projekt': 4 });
    // Filter „Ohne Projekt“
    const noneRep = (await app.inject({ url: '/api/reports/summary?from=2027-03-01&to=2027-03-31&projectId=none', headers: admin })).json();
    expect(noneRep.totals.hours).toBe(4);

    // Archiviertes Projekt kann nicht neu gebucht werden, alte Einträge bleiben
    await app.inject({ method: 'PATCH', url: `/api/projects/${p2.id}`, headers: admin, payload: { active: false } });
    expect((await mk({ projectId: p2.id })).statusCode).toBe(400);
    expect((await mk({ projectId: p1.id })).statusCode).toBe(201);

    // Projekt eines Eintrags nachträglich ändern / entfernen
    const e = withP.json();
    const patched = await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: emp, payload: { projectId: null } });
    expect(patched.json().projectId).toBeNull();
  });

  it('Mehrere Projekte in einem Speichern ändern (ganz oder gar nicht)', async () => {
    const admin = (await login('admin@t.de')).headers;
    const list = (await app.inject({ url: '/api/projects', headers: admin })).json();
    const [a, b] = list;
    const ok = await app.inject({ method: 'PUT', url: '/api/projects', headers: admin, payload: { changes: [{ id: a.id, name: 'Umbenannt A' }, { id: b.id, active: true }] } });
    expect(ok.statusCode).toBe(200);
    const clash = await app.inject({ method: 'PUT', url: '/api/projects', headers: admin, payload: { changes: [{ id: b.id, name: 'Umbenannt A' }, { id: a.id, active: false }] } });
    expect(clash.statusCode).toBe(409);
    const after = (await app.inject({ url: '/api/projects', headers: admin })).json();
    expect(after.find((x: { id: string }) => x.id === a.id)).toMatchObject({ name: 'Umbenannt A', active: true }); // nichts halb gespeichert
  });
});

describe('Einstellungen: Firma & Darstellung', () => {
  it('Firmenname ist einstellbar (nur Chef) und Standard ist die Steuer-Pause', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    expect((await app.inject({ url: '/api/settings', headers: ma })).json().companyName).toBe('Steuer-Pause');
    expect((await app.inject({ method: 'PUT', url: '/api/settings', headers: ma, payload: { companyName: 'X' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { companyName: '  ' } })).statusCode).toBe(400);
    const r = await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { companyName: 'Muster Steuerkanzlei' } });
    expect(r.json().companyName).toBe('Muster Steuerkanzlei');
    await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { companyName: 'Steuer-Pause' } });
  });

  it('Theme wird pro Benutzer in der Datenbank gespeichert', async () => {
    const ma = (await login('emp@t.de')).headers;
    expect((await app.inject({ url: '/api/auth/me', headers: ma })).json().theme).toBe('system'); // Standard
    expect((await app.inject({ method: 'PUT', url: '/api/auth/theme', headers: ma, payload: { theme: 'dark' } })).json().theme).toBe('dark');
    expect((await app.inject({ url: '/api/auth/me', headers: ma })).json().theme).toBe('dark');
    expect((await app.inject({ method: 'PUT', url: '/api/auth/theme', headers: ma, payload: { theme: 'bunt' } })).statusCode).toBe(400);
    // andere Benutzer sind nicht betroffen
    const chef = (await login('admin@t.de')).headers;
    expect((await app.inject({ url: '/api/auth/me', headers: chef })).json().theme).toBe('system');
    // eine neue Sitzung (erneuter Login) bekommt dieselbe Einstellung aus der DB
    const again = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'emp@t.de', password: 'passwort-12345' } });
    expect(again.json().theme).toBe('dark');
    await app.inject({ method: 'PUT', url: '/api/auth/theme', headers: ma, payload: { theme: 'system' } });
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

  it('Vorschau nennt nicht mitgezählte Feiertage', async () => {
    const emp = (await login('emp@t.de')).headers; // Bayern
    const r = (await app.inject({ url: '/api/absences/preview?from=2027-01-04&to=2027-01-08', headers: emp })).json();
    expect(r.days).toBe(4);
    expect(r.calendarDays).toBe(5);
    expect(r.holidays).toEqual([{ date: '2027-01-06', name: 'Heilige Drei Könige' }]);
  });

});

describe('Rollen', () => {
  it('nur Chef sieht Verwaltung; MA sieht keine Kollegen-Details und keine Sätze', async () => {
    const ma = (await login('emp@t.de')).headers;
    const chef = (await login('admin@t.de')).headers;
    expect((await app.inject({ method: 'POST', url: '/api/users', headers: ma, payload: {} })).statusCode).toBe(403);
    const list = (await app.inject({ url: '/api/users', headers: ma })).json();
    const other = list.find((u: { name: string }) => u.name === 'Chefin');
    expect(other.email).toBeUndefined();
    const all = (await app.inject({ url: '/api/users', headers: chef })).json();
    expect(all.find((u: { name: string }) => u.name === 'Chefin').email).toBe('chef@t.de'); // Chef sieht Details
  });
});

describe('Mitarbeiter: ein Speichern für alles', () => {
  it('speichert Stammdaten, Sollzeit-Verlauf und Urlaubsansprüche atomar in einem Aufruf', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'one@t.de', name: 'Ein Speichern', role: 'ma', state: 'NW', employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } })).json();
    const res = await app.inject({
      method: 'PATCH', url: `/api/users/${u.id}`, headers: chef,
      payload: {
        state: 'HH', name: 'Neuer Name',
        schedules: [{ validFrom: '2026-01-05', weeklyHours: 40 }, { validFrom: '2026-07-01', weeklyHours: 30 }],
        entitlements: [{ year: 2026, days: 28, carryover: 2 }, { year: 2027, days: 30, carryover: 0 }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'HH', name: 'Neuer Name' });
    const sch = (await app.inject({ url: `/api/users/${u.id}/schedules`, headers: chef })).json();
    expect(sch.map((x: { validFrom: string; weeklyHours: number }) => [x.validFrom, x.weeklyHours])).toEqual([['2026-01-05', 40], ['2026-07-01', 30]]);
    const ent = (await app.inject({ url: `/api/users/${u.id}/entitlements`, headers: chef })).json();
    expect(ent.map((x: { year: number; days: number; carryover: number }) => [x.year, x.days, x.carryover])).toEqual([[2026, 28, 2], [2027, 30, 0]]);

    // Der Sollzeit-Verlauf wird vollständig ersetzt (Zeile entfernt = gelöscht)
    await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { schedules: [{ validFrom: '2026-01-05', weeklyHours: 35 }] } });
    expect((await app.inject({ url: `/api/users/${u.id}/schedules`, headers: chef })).json()).toHaveLength(1);

    // Ungültig → nichts wird geändert (atomar)
    const bad = await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { name: 'Sollte nicht gelten', schedules: [{ validFrom: '2026-01-05', weeklyHours: 10 }, { validFrom: '2026-01-05', weeklyHours: 20 }] } });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { schedules: [] } })).statusCode).toBe(400);
    const after = (await app.inject({ url: '/api/users', headers: chef })).json().find((x: { id: string }) => x.id === u.id);
    expect(after.name).toBe('Neuer Name');
    expect(after.weeklyHours).toBe(35);
  });
});

describe('Krankmeldung & Krankschreibung', () => {
  it('Krankheitsphasen über die Schwelle brauchen eine vom Chef bestätigte Krankschreibung', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const sick = (startDate: string, endDate: string) => app.inject({ method: 'POST', url: '/api/absences', headers: ma, payload: { type: 'sick', startDate, endDate } });
    const sickNotes = () => app.inject({ url: '/api/absences/sick-notes', headers: chef }).then((r) => r.json());
    const mine = () => app.inject({ url: '/api/absences?year=2027', headers: ma }).then((r) => r.json().filter((a: { type: string; status: string }) => a.type === 'sick' && a.status === 'approved'));

    // Mo–Mi (3 Kalendertage) → bei Schwelle 3 noch keine Krankschreibung nötig; Krank wird ohne Genehmigung eingetragen
    const first = await sick('2027-06-07', '2027-06-09');
    expect(first.statusCode).toBe(201);
    expect(first.json().status).toBe('approved');
    expect((await sickNotes())).toHaveLength(0);
    expect((await mine())[0].sickNote.required).toBe(false);

    // Fr allein: Do dazwischen ist ein Arbeitstag → getrennte Phase
    await sick('2027-06-11', '2027-06-11');
    expect(await sickNotes()).toHaveLength(0);

    // Do dazu → alles Mo–Fr ist eine Phase mit 5 Kalendertagen → Krankschreibung nötig
    await sick('2027-06-10', '2027-06-10');
    const open = await sickNotes();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ userName: 'Mitarbeiter', start: '2027-06-07', end: '2027-06-11', calendarDays: 5, afterDays: 3 });
    const m = await mine();
    expect(m.every((a: { sickNote: { required: boolean; confirmed: boolean } }) => a.sickNote.required && !a.sickNote.confirmed)).toBe(true);

    // Wochenende überbrückt: Mo danach gehört zur selben Phase (7 Kalendertage)
    await sick('2027-06-14', '2027-06-14');
    expect((await sickNotes())[0]).toMatchObject({ end: '2027-06-14', calendarDays: 8 });

    // Andere Mitarbeiter sehen Krank (rot), aber keinen Krankschreibungs-Status; der Chef sieht ihn
    const team = (token: typeof ma) => app.inject({ url: '/api/absences/team?from=2027-06-01&to=2027-06-30', headers: token }).then((r) => r.json());
    const asChef = await team(chef);
    expect(asChef.find((a: { type: string }) => a.type === 'sick').sickNote.required).toBe(true);
    const mgr = (await login('chef@t.de')).headers; // zweiter Chef
    expect((await team(mgr)).filter((a: { type: string }) => a.type === 'sick')).toHaveLength(4);

    // MA darf die Krankschreibung nicht selbst bestätigen
    const id = open[0].absenceId;
    expect((await app.inject({ method: 'POST', url: `/api/absences/${id}/sick-note`, headers: ma, payload: { received: true } })).statusCode).toBe(403);

    // Chef bestätigt → Phase erledigt, Liste leer; MA sieht „bestätigt“
    expect((await app.inject({ method: 'POST', url: `/api/absences/${id}/sick-note`, headers: chef, payload: { received: true } })).statusCode).toBe(200);
    expect(await sickNotes()).toHaveLength(0);
    const after = (await mine())[0].sickNote;
    expect(after).toMatchObject({ required: true, confirmed: true, confirmedByName: 'Admin' });

    // Widerruf bringt sie zurück
    await app.inject({ method: 'POST', url: `/api/absences/${id}/sick-note`, headers: chef, payload: { received: false } });
    expect(await sickNotes()).toHaveLength(1);

    // Einstellung: Schwelle ändern/abschalten
    const set = (v: number | null) => app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { sickNoteAfterDays: v } });
    expect((await set(10)).statusCode).toBe(200);
    expect(await sickNotes()).toHaveLength(0); // 8 Tage ≤ 10
    await set(null);
    expect(await sickNotes()).toHaveLength(0);
    await set(3);
    expect(await sickNotes()).toHaveLength(1);
  });
});

describe('Benutzer bearbeiten', () => {
  it('Chef kann das eigene Bundesland ändern, aber sich nicht selbst deaktivieren oder herabstufen', async () => {
    const chef = (await login('admin@t.de')).headers;
    const me = (await app.inject({ url: '/api/auth/me', headers: chef })).json();
    const ok = await app.inject({ method: 'PATCH', url: `/api/users/${me.id}`, headers: chef, payload: { state: 'BE', active: true, role: 'chef' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().state).toBe('BE');
    expect((await app.inject({ method: 'PATCH', url: `/api/users/${me.id}`, headers: chef, payload: { active: false } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `/api/users/${me.id}`, headers: chef, payload: { role: 'ma' } })).statusCode).toBe(400);
    await app.inject({ method: 'PATCH', url: `/api/users/${me.id}`, headers: chef, payload: { state: 'NW' } }); // zurück
  });
});

describe('Überstundenkonto & Sollzeit-Verlauf', () => {
  it('rechnet Soll mit Verlauf, Abwesenheit und Anfangssaldo', async () => {
    const chef = (await login('admin@t.de')).headers;
    const created = await app.inject({
      method: 'POST', url: '/api/users', headers: chef,
      payload: { email: 'ot@t.de', name: 'Ü-Konto', role: 'ma', state: 'NW', employmentStart: '2026-01-05', weeklyHours: 40, openingOvertimeHours: 10, password: 'passwort-12345' },
    });
    expect(created.statusCode).toBe(201);
    const u = created.json();
    expect(u.weeklyHours).toBe(40);
    // Neuer Benutzer bekommt automatisch Urlaubsanspruch für das laufende Jahr (Standard 30)
    const year = new Date().getFullYear();
    const bal = await app.inject({ url: `/api/absences/balance?year=${year}&userId=${u.id}`, headers: chef });
    expect(bal.json().entitlement).toBe(30);

    // ab 02.02. nur noch 20 Std./Woche
    expect((await app.inject({ method: 'PUT', url: `/api/users/${u.id}/schedules/2026-02-02`, headers: chef, payload: { weeklyHours: 20 } })).statusCode).toBe(200);
    // letzter Eintrag darf nicht gelöscht werden, wenn er der einzige wäre
    const sch = (await app.inject({ url: `/api/users/${u.id}/schedules`, headers: chef })).json();
    expect(sch).toHaveLength(2);

    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/2026`, headers: chef, payload: { days: 30 } });
    const abs = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-02-09', endDate: '2026-02-10' } });
    expect(abs.json().status).toBe('approved'); // durch Chef erfasst → direkt genehmigt

    // 12.01.2026 08:00–16:00 Berlin (UTC+1) = 8 Std.
    const e = await app.inject({ method: 'POST', url: '/api/time/entries', headers: chef, payload: { userId: u.id, startedAt: '2026-01-12T07:00:00Z', endedAt: '2026-01-12T15:00:00Z' } });
    expect(e.statusCode).toBe(201);

    const r = (await app.inject({ url: `/api/reports/overtime?userId=${u.id}&through=2026-02-27`, headers: chef })).json();
    expect(r.months.map((m: { month: string }) => m.month)).toEqual(['2026-01', '2026-02']);
    const [jan, feb] = r.months;
    expect(jan.targetHours).toBe(160); // 20 Arbeitstage ab Mo 05.01. × 8
    expect(jan.actualHours).toBe(8);
    expect(jan.cumulativeHours).toBe(10 + 8 - 160);
    expect(feb.absenceDays).toBe(2);
    expect(feb.targetHours).toBe((20 - 2) * 4); // 20 Arbeitstage × 4 Std., 2 Tage Urlaub
    expect(r.balanceHours).toBe(10 + 8 - 160 - 72);

    // MA sieht nur das eigene Konto
    const ma = (await login('emp@t.de')).headers;
    expect((await app.inject({ url: `/api/reports/overtime?userId=${u.id}`, headers: ma })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/reports/overtime', headers: ma })).statusCode).toBe(200);
  });
});

describe('Pause & Nachvollziehbarkeit', () => {
  it('Pause teilt den Eintrag in zwei Einträge (vor/nach der Pause)', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const projects = (await app.inject({ url: '/api/projects', headers: ma })).json();
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { projectId: projects[0].id, ...payload } });

    // 08:00–12:00, Pause 10:00 für 30 Min → 08:00–10:00 und 10:30–12:00
    const res = await post({ startedAt: '2027-04-01T08:00:00Z', endedAt: '2027-04-01T12:00:00Z', breakAt: '2027-04-01T10:00:00Z', breakMinutes: 30, description: 'Mit Pause' });
    expect(res.statusCode).toBe(201);
    const parts = res.json().parts;
    expect(parts).toHaveLength(2);
    expect([parts[0].startedAt, parts[0].endedAt, parts[1].startedAt, parts[1].endedAt]).toEqual([
      '2027-04-01T08:00:00.000Z', '2027-04-01T10:00:00.000Z', '2027-04-01T10:30:00.000Z', '2027-04-01T12:00:00.000Z',
    ]);

    // Fehlerfälle
    expect((await post({ startedAt: '2027-04-02T08:00:00Z', endedAt: '2027-04-02T12:00:00Z', breakMinutes: 30 })).statusCode).toBe(400); // Pausenbeginn fehlt
    expect((await post({ startedAt: '2027-04-02T08:00:00Z', endedAt: '2027-04-02T12:00:00Z', breakAt: '2027-04-02T07:00:00Z', breakMinutes: 30 })).statusCode).toBe(400); // vor Beginn
    expect((await post({ startedAt: '2027-04-02T08:00:00Z', endedAt: '2027-04-02T12:00:00Z', breakAt: '2027-04-02T11:45:00Z', breakMinutes: 30 })).statusCode).toBe(400); // nach Ende
    // Ohne Pause bleibt es ein Eintrag
    expect((await post({ startedAt: '2027-04-02T08:00:00Z', endedAt: '2027-04-02T09:00:00Z' })).json().parts).toHaveLength(1);

    // Bericht: 2 h + 1,5 h = 3,5 h (Pause zählt nicht); zwei Zeilen im CSV, keine Pausenspalte
    const rep = (await app.inject({ url: '/api/reports/summary?from=2027-04-01&to=2027-04-01&groupBy=day', headers: chef })).json();
    expect(rep.totals.hours).toBe(3.5);
    const csv = (await app.inject({ url: '/api/reports/csv?from=2027-04-01&to=2027-04-01', headers: chef })).body;
    expect(csv.split('\r\n')[0]).not.toContain('Pause'); // Kopfzeile ohne Pausenspalte
    expect(csv).toContain(';2,00');
    expect(csv).toContain(';1,50');
  });

  it('Pause beim Bearbeiten teilt einen bestehenden Eintrag', async () => {
    const ma = (await login('emp@t.de')).headers;
    const projects = (await app.inject({ url: '/api/projects', headers: ma })).json();
    const e = (await app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { projectId: projects[0].id, startedAt: '2027-04-05T08:00:00Z', endedAt: '2027-04-05T16:00:00Z' } })).json();
    const split = await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: ma, payload: { breakAt: '2027-04-05T12:00:00Z', breakMinutes: 45 } });
    expect(split.statusCode).toBe(200);
    const parts = split.json().parts;
    expect(parts).toHaveLength(2);
    expect(parts[0].id).toBe(e.id); // der Original-Eintrag wird der erste Teil
    expect(parts[0].endedAt).toBe('2027-04-05T12:00:00.000Z');
    expect(parts[1].startedAt).toBe('2027-04-05T12:45:00.000Z');
    expect(parts[1].endedAt).toBe('2027-04-05T16:00:00.000Z');
  });

  it('protokolliert Erstellt/Geändert (wann und von wem)', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const projects = (await app.inject({ url: '/api/projects', headers: ma })).json();
    const e = (await app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { projectId: projects[0].id, startedAt: '2027-04-08T08:00:00Z', endedAt: '2027-04-08T09:00:00Z', description: 'Original' } })).json();
    const list = () => app.inject({ url: '/api/time/entries?from=2027-04-08T00:00:00Z&to=2027-04-09T00:00:00Z', headers: ma }).then((r) => r.json());
    const [before] = await list();
    expect(before.createdByName).toBe('Mitarbeiter');
    expect(before.updatedByName).toBe('Mitarbeiter');
    await new Promise((r) => setTimeout(r, 20));
    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: chef, payload: { description: 'Vom Chef geändert' } })).statusCode).toBe(200);
    const [after] = await list();
    expect(after.description).toBe('Vom Chef geändert');
    expect(after.createdByName).toBe('Mitarbeiter'); // Ersteller bleibt
    expect(after.updatedByName).toBe('Admin'); // geändert vom Chef
    expect(new Date(after.updatedAt).getTime()).toBeGreaterThan(new Date(before.updatedAt).getTime());
    expect(after.createdAt).toBe(before.createdAt);
  });

  it('Timer-Endpunkte gibt es nicht mehr', async () => {
    const ma = (await login('emp@t.de')).headers;
    expect((await app.inject({ method: 'POST', url: '/api/time/start', headers: ma, payload: {} })).statusCode).toBe(404);
  });
});

describe('Sperren von Zeiträumen', () => {
  it('sperrt Anlegen/Ändern/Löschen; Chef-Ausnahme nur per Einstellung', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const projects = (await app.inject({ url: '/api/projects', headers: ma })).json();
    const mk = (headers: typeof ma, day: string) =>
      app.inject({ method: 'POST', url: '/api/time/entries', headers, payload: { projectId: projects[0].id, startedAt: `${day}T08:00:00Z`, endedAt: `${day}T09:00:00Z` } });

    const open = (await mk(ma, '2027-05-10')).json(); // vor der Sperre angelegt
    expect(open.id).toBeTruthy();

    const put = await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { lockedUntil: '2027-05-31' } });
    expect(put.json().effectiveLockedUntil).toBe('2027-05-31');
    expect((await app.inject({ method: 'PUT', url: '/api/settings', headers: ma, payload: { lockedUntil: null } })).statusCode).toBe(403);

    expect((await mk(ma, '2027-05-20')).statusCode).toBe(423);
    expect((await mk(chef, '2027-05-20')).statusCode).toBe(423); // Chef standardmäßig auch gesperrt
    expect((await mk(ma, '2027-06-02')).statusCode).toBe(201);   // nach der Sperre ok

    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${open.id}`, headers: ma, payload: { description: 'x' } })).statusCode).toBe(423);
    expect((await app.inject({ method: 'DELETE', url: `/api/time/entries/${open.id}`, headers: ma })).statusCode).toBe(423);
    // Verschieben aus der Sperre heraus ist ebenfalls verboten (Alt-Datum liegt in der Sperre)
    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${open.id}`, headers: ma, payload: { startedAt: '2027-06-10T08:00:00Z', endedAt: '2027-06-10T09:00:00Z' } })).statusCode).toBe(423);

    const list = (await app.inject({ url: `/api/time/entries?from=2027-05-01T00:00:00Z&to=2027-07-01T00:00:00Z`, headers: ma })).json();
    expect(list.find((e: { id: string }) => e.id === open.id).locked).toBe(true);
    expect(list.filter((e: { locked: boolean }) => !e.locked).length).toBeGreaterThan(0);

    // Chef-Ausnahme aktivieren
    await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { chefBypassLock: true } });
    expect((await mk(chef, '2027-05-20')).statusCode).toBe(201);
    expect((await mk(ma, '2027-05-21')).statusCode).toBe(423); // MA bleibt gesperrt

    await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { lockedUntil: null, chefBypassLock: false } });
    expect((await mk(ma, '2027-05-22')).statusCode).toBe(201);
  });

  it('Rückwirkungsgrenze: nur die letzten N Tage sind bearbeitbar', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const projects = (await app.inject({ url: '/api/projects', headers: ma })).json();
    const isoDaysAgo = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    const mk = (n: number) => app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { projectId: projects[0].id, startedAt: `${isoDaysAgo(n)}T10:00:00Z`, endedAt: `${isoDaysAgo(n)}T11:00:00Z` } });

    const s = (await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { pastDaysLimit: 3 } })).json();
    expect(s.pastDaysLimit).toBe(3);
    expect(s.effectiveLockedUntil).toBe(isoDaysAgo(4)); // heute + 3 Tage zurück erlaubt, 4 Tage zurück gesperrt
    expect((await mk(0)).statusCode).toBe(201);
    expect((await mk(3)).statusCode).toBe(201);
    expect((await mk(4)).statusCode).toBe(423);
    expect((await mk(30)).statusCode).toBe(423);

    // 0 = nur heute
    await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { pastDaysLimit: 0 } });
    expect((await mk(0)).statusCode).toBe(201);
    expect((await mk(1)).statusCode).toBe(423);

    // null = unbegrenzt
    await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { pastDaysLimit: null } });
    expect((await mk(30)).statusCode).toBe(201);
  });
});

