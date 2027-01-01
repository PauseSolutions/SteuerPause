import {
  absencePreviewSchema, absenceSchema, apiErrorSchema, balanceSchema, complianceIssueSchema, entitlementSchema, entrySchema, groupSchema, holidaySchema, meSchema, overtimeSchema, clientSchema, serviceSchema, recentTargetSchema,
  scheduleSchema, sessionInfoSchema, settingsSchema, sickTodoSchema, stateInfoSchema, teamOverviewSchema, userSchema, userWorkdaysSchema,
} from '@pause-zeit/shared';
import { z } from 'zod';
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
  // Die meisten Tests brauchen nur „irgendeine“ Zeit: Buchungen ohne Mandant bekommen automatisch Intern / erste Kategorie.
  // Tests zur Pflichtangabe senden `noTarget: true` (wird entfernt) und sehen damit den echten Fehler.
  const raw = app.inject.bind(app) as (o: unknown) => Promise<unknown>;
  let target: { clientId: string; serviceId: string } | undefined;
  (app as unknown as { inject: (o: unknown) => Promise<unknown> }).inject = async (o: unknown) => {
    const opt = o as { method?: string; url?: string; payload?: Record<string, unknown>; headers?: unknown };
    if (opt && opt.method === 'POST' && opt.url === '/api/time/entries' && opt.payload && typeof opt.payload === 'object') {
      const pl = opt.payload as Record<string, unknown>;
      if (pl.noTarget) { const { noTarget: _n, ...rest } = pl; return raw({ ...opt, payload: rest }); }
      if (!('clientId' in pl) && !('activities' in pl)) {
        if (!target) {
          const list = (await raw({ method: 'GET', url: '/api/clients?limit=1', headers: opt.headers }) as { json: () => { items: { id: string }[] } }).json().items[0]!;
          const sv = (await raw({ method: 'GET', url: `/api/clients/${list.id}/services`, headers: opt.headers }) as { json: () => { id: string; name: string }[] }).json();
          target = { clientId: list.id, serviceId: sv.find((x) => x.name === 'Schulung')!.id };
        }
        return raw({ ...opt, payload: { ...target, ...pl } });
      }
    }
    return raw(o);
  };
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

  it('Mitarbeiter dürfen keine Mandanten anlegen', async () => {
    const { headers } = await login('emp@t.de');
    const res = await app.inject({ method: 'POST', url: '/api/clients', headers, payload: { name: 'X' } });
    expect(res.statusCode).toBe(403);
  });

  it('Kunden, Stundensätze und Umsatz gibt es nicht mehr', async () => {
    const { headers } = await login('admin@t.de');
    expect((await app.inject({ method: 'POST', url: '/api/customers', headers, payload: { name: 'X' } })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/customers', headers })).statusCode).toBe(404);
  });
});

describe('Mandanten, Leistungen & Zeiterfassung', () => {
  it('Mandant und Leistung sind Pflicht; Intern hat Kategorien; Berichte rechnen Stunden ohne Geld', async () => {
    const admin = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;

    // „Intern“ gibt es von Anfang an, mit Kategorien
    const list = (await app.inject({ url: '/api/clients', headers: emp })).json();
    expect(list.items[0]).toMatchObject({ kind: 'internal', name: 'Intern' });
    const intern = list.items[0];
    const cats = (await app.inject({ url: `/api/clients/${intern.id}/services`, headers: emp })).json();
    expect(cats.map((c: { name: string }) => c.name)).toEqual(['Schulung', 'Verwaltung', 'Akquise', 'Team & Organisation', 'Ohne Kategorie']);
    const schulung = cats[0];

    // Mandant anlegen: bekommt 5 Standard-Leistungen
    const m = (await app.inject({ method: 'POST', url: '/api/clients', headers: admin, payload: { name: 'Müller GmbH', number: '10001' } })).json();
    expect((await app.inject({ method: 'POST', url: '/api/clients', headers: admin, payload: { name: 'Doppelt', number: '10001' } })).statusCode).toBe(409);
    const ms = (await app.inject({ url: `/api/clients/${m.id}/services`, headers: emp })).json();
    expect(ms.map((s: { name: string }) => s.name)).toEqual(['Finanzbuchhaltung', 'Lohnbuchhaltung', 'Jahresabschluss / Steuererklärung', 'Steuererklärung', 'Diverses', 'Extra Arbeit']);

    let slot = 0; // jede Buchung bekommt ein eigenes 2-Stunden-Fenster (keine Doppelbuchung erlaubt)
    const mk = (payload: object) => { const h = 4 + 3 * slot++; const pad = (n: number) => String(n).padStart(2, '0'); return app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { startedAt: `2027-03-01T${pad(h)}:00:00Z`, endedAt: `2027-03-01T${pad(h + 2)}:00:00Z`, ...payload } }); };

    // Pflicht: ohne Mandant/Leistung kein Eintrag, falsche Kombination ebenso
    expect((await mk({ noTarget: true })).statusCode).toBe(400);
    expect((await mk({ noTarget: true, clientId: m.id })).statusCode).toBe(400);
    expect((await mk({ clientId: m.id, serviceId: schulung.id })).statusCode).toBe(400); // Leistung gehört zu Intern
    const ok = await mk({ clientId: m.id, serviceId: ms[1].id });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ clientId: m.id, serviceId: ms[1].id });
    expect((await mk({ clientId: intern.id, serviceId: schulung.id })).statusCode).toBe(201);
    expect(JSON.stringify(ok.json())).not.toMatch(/rate|revenue|customer/i);
    const bad = await app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { clientId: m.id, serviceId: ms[0].id, startedAt: '2027-03-01T10:00:00Z', endedAt: '2027-03-01T09:00:00Z' } });
    expect(bad.statusCode).toBe(400);

    // Berichte nach Mandant und nach Leistung; Summe nur Stunden
    const rep = (await app.inject({ url: '/api/reports/summary?from=2027-03-01&to=2027-03-31&groupBy=client', headers: admin })).json();
    expect(rep.totals).toEqual({ hours: 4 });
    expect(Object.fromEntries(rep.groups.map((g: { label: string; hours: number }) => [g.label, g.hours]))).toEqual({ '10001 · Müller GmbH': 2, Intern: 2 });
    const bySvc = (await app.inject({ url: '/api/reports/summary?from=2027-03-01&to=2027-03-31&groupBy=service', headers: admin })).json();
    expect(Object.fromEntries(bySvc.groups.map((g: { label: string; hours: number }) => [g.label, g.hours]))).toEqual({ Lohnbuchhaltung: 2, Schulung: 2 });
    expect((await app.inject({ url: `/api/reports/summary?from=2027-03-01&to=2027-03-31&clientId=${m.id}`, headers: admin })).json().totals.hours).toBe(2);

    // Archivierte Leistung/Mandant ist nicht mehr buchbar, alte Zeiten bleiben
    await app.inject({ method: 'PATCH', url: `/api/clients/${m.id}/services/${ms[1].id}`, headers: admin, payload: { active: false } });
    expect((await mk({ clientId: m.id, serviceId: ms[1].id })).statusCode).toBe(400);
    expect((await mk({ clientId: m.id, serviceId: ms[0].id })).statusCode).toBe(201);
    expect((await app.inject({ method: 'DELETE', url: `/api/clients/${m.id}/services/${ms[1].id}`, headers: admin })).statusCode).toBe(409); // hat Buchungen
    expect((await app.inject({ method: 'DELETE', url: `/api/clients/${m.id}`, headers: admin })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/api/clients/${intern.id}`, headers: admin })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: `/api/clients/${m.id}`, headers: emp, payload: { active: false } })).statusCode).toBe(403);

    // Ziel eines Eintrags nachträglich ändern
    const e = ok.json();
    const patched = await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: emp, payload: { clientId: intern.id, serviceId: cats[1].id } });
    expect(patched.json()).toMatchObject({ clientId: intern.id, serviceId: cats[1].id });
    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: emp, payload: { clientId: intern.id } })).statusCode).toBe(400); // nur zusammen
  });

  it('Suche mit Nachladen, „Zuletzt verwendet“ und 800 Testmandanten', async () => {
    const admin = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;
    expect((await app.inject({ method: 'POST', url: '/api/clients/demo', headers: emp, payload: {} })).statusCode).toBe(403);
    const made = (await app.inject({ method: 'POST', url: '/api/clients/demo', headers: admin, payload: {} })).json();
    expect(made.created).toBe(800);
    const page1 = (await app.inject({ url: '/api/clients?limit=30', headers: emp })).json();
    expect(page1.items).toHaveLength(30);
    expect(page1.total).toBeGreaterThanOrEqual(801);
    expect(page1.hasMore).toBe(true);
    expect(page1.items[0].kind).toBe('internal'); // „Intern“ immer zuerst
    const page2 = (await app.inject({ url: '/api/clients?limit=30&offset=30', headers: emp })).json();
    expect(page2.items[0].id).not.toBe(page1.items[0].id);
    // Suche im Namen und in der Nummer
    const byNo = (await app.inject({ url: '/api/clients?q=10050', headers: emp })).json();
    expect(byNo.items[0].number).toBe('10050');
    const sample = page1.items[5].name.split(' ')[1];
    const byName = (await app.inject({ url: `/api/clients?q=${encodeURIComponent(sample.toLowerCase())}`, headers: emp })).json();
    expect(byName.items.length).toBeGreaterThan(0);
    expect(byName.items.every((c: { name: string; number: string | null }) => c.name.toLowerCase().includes(sample.toLowerCase()) || (c.number ?? '').startsWith(sample))).toBe(true);
    // Sonderzeichen brechen die Suche nicht
    expect((await app.inject({ url: `/api/clients?q=${encodeURIComponent("%_\\'")}`, headers: emp })).statusCode).toBe(200);
    // Zuletzt verwendet
    const c = byNo.items[0];
    const svc = (await app.inject({ url: `/api/clients/${c.id}/services`, headers: emp })).json();
    expect(svc).toHaveLength(6);
    await app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { clientId: c.id, serviceId: svc[2].id, startedAt: '2027-05-03T08:00:00Z', endedAt: '2027-05-03T10:00:00Z' } });
    const recent = (await app.inject({ url: '/api/clients/recent', headers: emp })).json();
    expect(recent[0]).toMatchObject({ clientId: c.id, serviceId: svc[2].id });
    // Jeder Testmandant gehört einem Kollegen; eigene stehen zuerst, „mine=1“ zeigt nur eigene (plus Intern)
    const mine = (await app.inject({ url: '/api/clients?mine=1&limit=100', headers: emp })).json();
    const own = mine.items.filter((x: { kind: string }) => x.kind !== 'internal');
    expect(own.length).toBeGreaterThan(50);
    const ownerId = own[0].ownerId;
    expect(ownerId).toBeTruthy();
    expect(own.every((x: { ownerId: string }) => x.ownerId === ownerId)).toBe(true);
    expect(page1.items[1].ownerId).toBe(ownerId); // direkt nach „Intern“ kommen die eigenen
    expect(page1.items[1].ownerName).toBeTruthy();
    expect(page1.items[1].street).toBeTruthy(); expect(page1.items[1].email).toMatch(/@/); // Testmandanten haben Anschrift und E-Mail
    const others = (await app.inject({ url: '/api/clients?mine=1&limit=100', headers: admin })).json().items.filter((x: { kind: string }) => x.kind !== 'internal');
    expect(others[0].ownerId).not.toBe(ownerId);
    // „Zuletzt“ wird mit eigenen Mandanten aufgefüllt (jeweils erste Leistung)
    expect(recent.length).toBe(8);
    expect(recent.some((x: { reason: string }) => x.reason === 'own')).toBe(true);
    expect(recent[0].reason).toBe('recent');
    // Testmandanten entfernen: ohne Buchungen weg, mit Buchungen archiviert
    const rm = (await app.inject({ method: 'DELETE', url: '/api/clients/demo', headers: admin })).json();
    expect(rm).toEqual({ deleted: 799, archived: 1 });
    expect((await app.inject({ url: '/api/clients?limit=100', headers: emp })).json().items.some((x: { source?: string }) => x.source === 'demo')).toBe(false);
  });

  it('Standardtag: zentral für die Firma, pro Wochentag überschreibbar', async () => {
    const admin = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;
    expect((await app.inject({ url: '/api/settings', headers: emp })).json().defaultDay).toEqual({ start: '08:00', end: '16:30', breakAt: '12:00', breakMin: 30 });
    expect((await app.inject({ method: 'PUT', url: '/api/settings', headers: emp, payload: { defaultDay: { start: '09:00', end: '17:00', breakAt: '12:00', breakMin: 30 } } })).statusCode).toBe(403);
    const bad = await app.inject({ method: 'PUT', url: '/api/settings', headers: admin, payload: { defaultDay: { start: '09:00', end: '08:00', breakAt: '', breakMin: 0 } } });
    expect(bad.statusCode).toBe(400);
    const ok = (await app.inject({ method: 'PUT', url: '/api/settings', headers: admin, payload: { defaultDay: { start: '09:00', end: '17:30', breakAt: '12:30', breakMin: 45 } } })).json();
    expect(ok.defaultDay.start).toBe('09:00');
    // eigene Zeiten je Wochentag
    const mine = await app.inject({ method: 'PUT', url: '/api/auth/day-templates', headers: emp, payload: { templates: { '1': { start: '07:30', end: '14:00', breakAt: '10:00', breakMin: 30 }, '5': { start: '08:00', end: '12:00', breakAt: '', breakMin: 0 }, '3': null } } });
    expect(mine.statusCode, mine.body).toBe(200);
    expect(mine.json().dayTemplates['1'].start).toBe('07:30');
    expect(Object.keys(mine.json().dayTemplates).sort()).toEqual(['1', '5']);
    expect((await app.inject({ url: '/api/auth/me', headers: emp })).json().dayTemplates['5'].end).toBe('12:00');
    expect((await app.inject({ method: 'PUT', url: '/api/auth/day-templates', headers: emp, payload: { templates: { '2': { start: '08:00', end: '16:00', breakAt: '07:00', breakMin: 30 } } } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/auth/day-templates', headers: emp, payload: { templates: {} } })).json().dayTemplates).toBeNull();
  });

  it('Mandant = Kunde: übernehmen, verknüpfen und gebuchte Zeiten bei der Rechnung sehen', async () => {
    const admin = (await login('admin@t.de')).headers;
    const cl = (await app.inject({ method: 'POST', url: '/api/clients', headers: admin, payload: { name: 'Kunde Zeiten GmbH', number: '77001' } })).json();
    const svc = (await app.inject({ url: `/api/clients/${cl.id}/services`, headers: admin })).json();
    const cust = (await app.inject({ method: 'POST', url: '/api/invoicing/customers/from-client', headers: admin, payload: { clientId: cl.id } })).json();
    expect(cust).toMatchObject({ name: 'Kunde Zeiten GmbH', number: '77001', clientId: cl.id });
    const again = (await app.inject({ method: 'POST', url: '/api/invoicing/customers/from-client', headers: admin, payload: { clientId: cl.id } })).json();
    expect(again.id).toBe(cust.id); // kein Duplikat
    // ohne E-Mail gibt es eine Papierrechnung: die Anschrift ist dann keine Pflicht (nur für die E-Rechnung)
    const listed = (await app.inject({ url: '/api/invoicing/customers', headers: admin })).json().find((c: { id: string }) => c.id === cust.id);
    expect(listed.missing).toEqual([]);
    expect(listed.missing).not.toContain('E-Mail'); // ohne E-Mail gibt es eine Papierrechnung
    // Anschrift am Mandanten ergänzen und als neuer Kunde übernehmen → vollständig
    const cl2 = (await app.inject({ method: 'POST', url: '/api/clients', headers: admin, payload: { name: 'Voll GmbH', number: '77002', street: 'Weg 1', zip: '20095', city: 'Hamburg', email: 'a@voll.example' } })).json();
    const cust2 = (await app.inject({ method: 'POST', url: '/api/invoicing/customers/from-client', headers: admin, payload: { clientId: cl2.id } })).json();
    expect(cust2).toMatchObject({ street: 'Weg 1', city: 'Hamburg', email: 'a@voll.example' });
    expect((await app.inject({ url: '/api/invoicing/customers', headers: admin })).json().find((c: { id: string }) => c.id === cust2.id).missing).toEqual([]);
    const mk = (h: number, sid: string, d: string) => app.inject({ method: 'POST', url: '/api/time/entries', headers: admin, payload: { startedAt: `2026-03-${d}T0${h}:00:00Z`, endedAt: `2026-03-${d}T0${h + 1}:30:00Z`, clientId: cl.id, serviceId: sid, description: 'Test', noTarget: true } });
    expect((await mk(8, svc[0].id, '10')).statusCode).toBe(201);
    expect((await mk(8, svc[1].id, '11')).statusCode).toBe(201);
    const all = (await app.inject({ url: `/api/invoicing/customers/${cust.id}/times`, headers: admin })).json();
    expect(all.byUser.reduce((n: number, u: { minutes: number }) => n + u.minutes, 0)).toBe(all.totalMinutes);
    expect(all).toMatchObject({ linked: true, count: 2, totalMinutes: 180 });
    expect(all.byService).toHaveLength(2);
    expect(all.entries[0].userName).toBeTruthy();
    const one = (await app.inject({ url: `/api/invoicing/customers/${cust.id}/times?from=2026-03-11&to=2026-03-11`, headers: admin })).json();
    expect(one).toMatchObject({ count: 1, totalMinutes: 90 });
    // ein Mandant nur für einen Kunden; Kunde ohne Mandant zeigt „nicht verknüpft“
    const other = (await app.inject({ method: 'POST', url: '/api/invoicing/customers', headers: admin, payload: { name: 'Anderer Kunde' } })).json();
    expect((await app.inject({ url: `/api/invoicing/customers/${other.id}/times`, headers: admin })).json().linked).toBe(false);
    expect((await app.inject({ method: 'PATCH', url: `/api/invoicing/customers/${other.id}`, headers: admin, payload: { clientId: cl.id } })).statusCode).toBe(409);
    const linked = (await app.inject({ method: 'POST', url: '/api/invoicing/customers/from-client', headers: admin, payload: { clientId: (await app.inject({ url: '/api/clients?limit=1', headers: admin })).json().items[0].id } }));
    expect(linked.statusCode).toBe(400); // „Intern“ ist kein Kunde
  });

  it('Eine Arbeitszeit mit mehreren Tätigkeiten teilt sich auf Mandanten und Leistungen auf', async () => {
    const admin = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;
    const a = (await app.inject({ method: 'POST', url: '/api/clients', headers: admin, payload: { name: 'Aufteilung A' } })).json();
    const b = (await app.inject({ method: 'POST', url: '/api/clients', headers: admin, payload: { name: 'Aufteilung B' } })).json();
    const sa = (await app.inject({ url: `/api/clients/${a.id}/services`, headers: emp })).json();
    const sb = (await app.inject({ url: `/api/clients/${b.id}/services`, headers: emp })).json();
    const intern = (await app.inject({ url: '/api/clients?limit=1', headers: emp })).json().items[0];
    const cats = (await app.inject({ url: `/api/clients/${intern.id}/services`, headers: emp })).json();
    // 08:00–16:30 mit Pause 12:00–12:30 → 8 h netto: 3 h A/Buchhaltung, 2 h B/Lohn, Rest (3 h) Intern/Schulung
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { startedAt: '2027-06-07T08:00:00Z', endedAt: '2027-06-07T16:30:00Z', breaks: [{ at: '2027-06-07T12:00:00Z', minutes: 30 }], ...payload } });
    const acts = [
      { clientId: a.id, serviceId: sa[0].id, minutes: 180, description: 'Monatsabschluss' },
      { clientId: b.id, serviceId: sb[2].id, minutes: 120, description: 'Lohn Mai' },
      { clientId: intern.id, serviceId: cats[0].id, description: 'Webinar' },
    ];
    const res = await post({ activities: acts });
    expect(res.statusCode).toBe(201);
    const parts = res.json().parts as { clientId: string; serviceId: string; description: string; startedAt: string; endedAt: string }[];
    const mins = (x: { startedAt: string; endedAt: string }) => (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 60000;
    const sum = (id: string) => parts.filter((p) => p.clientId === id).reduce((s, p) => s + mins(p), 0);
    expect(sum(a.id)).toBe(180); expect(sum(b.id)).toBe(120); expect(sum(intern.id)).toBe(180);
    expect(parts.reduce((s, p) => s + mins(p), 0)).toBe(480); // Pause zählt nicht
    expect(parts.every((p) => p.startedAt < p.endedAt)).toBe(true);
    // keine Zeit liegt in der Pause
    expect(parts.some((p) => p.startedAt < '2027-06-07T12:30:00.000Z' && p.endedAt > '2027-06-07T12:00:00.000Z')).toBe(false);
    // Summe stimmt nicht → 422
    const wrong = await app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { startedAt: '2027-06-08T08:00:00Z', endedAt: '2027-06-08T12:00:00Z', activities: [{ ...acts[0], minutes: 300 }, { ...acts[1], minutes: 60 }] } });
    expect(wrong.statusCode).toBe(422); expect(wrong.json().code).toBe('allocation_mismatch');
    // Dauer fehlt bei einer Tätigkeit, die nicht die letzte ist
    expect((await app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { startedAt: '2027-06-08T08:00:00Z', endedAt: '2027-06-08T12:00:00Z', activities: [{ clientId: a.id, serviceId: sa[0].id }, acts[1]] } })).statusCode).toBe(400);
    const rep = (await app.inject({ url: '/api/reports/summary?from=2027-06-07&to=2027-06-07&groupBy=client', headers: admin })).json();
    expect(rep.totals.hours).toBe(8);
    // Bearbeiten: einen Eintrag nachträglich auf zwei Mandanten aufteilen
    const one = (await app.inject({ method: 'POST', url: '/api/time/entries', headers: emp, payload: { startedAt: '2027-06-09T08:00:00Z', endedAt: '2027-06-09T12:00:00Z', ...acts[0] } })).json();
    const split = await app.inject({ method: 'PATCH', url: `/api/time/entries/${one.id}`, headers: emp, payload: { startedAt: '2027-06-09T08:00:00Z', endedAt: '2027-06-09T12:00:00Z', activities: [{ ...acts[0], minutes: 90 }, { clientId: acts[1]!.clientId, serviceId: acts[1]!.serviceId }] } });
    expect(split.statusCode).toBe(200);
    expect(split.json().parts).toHaveLength(2);
    expect(split.json().parts[0].id).toBe(one.id);
    expect(mins(split.json().parts[1])).toBe(150);
  });
});

describe('Keine Doppelbuchung', () => {
  it('Zeiten einer Person dürfen sich nicht überschneiden; Anschließen und andere Personen sind erlaubt', async () => {
    const ma = (await login('emp@t.de')).headers;
    const chef = (await login('admin@t.de')).headers;
    const post = (headers: typeof ma, startedAt: string, endedAt: string, extra: object = {}) => app.inject({ method: 'POST', url: '/api/time/entries', headers, payload: { startedAt, endedAt, ...extra } });
    const day = '2027-10-04';
    const at = (h: string) => `${day}T${h}:00Z`;

    const first = await post(ma, at('08:00'), at('10:00'));
    expect(first.statusCode).toBe(201);

    // Überschneidungen werden abgelehnt (teilweise, ganz enthalten, umschließend)
    for (const [a, b] of [['09:00', '11:00'], ['08:30', '09:30'], ['07:00', '12:00'], ['07:00', '08:30'], ['08:00', '10:00']]) {
      const r = await post(ma, at(a!), at(b!));
      expect(r.statusCode, `${a}–${b}`).toBe(409);
    }
    expect((await post(ma, at('09:00'), at('11:00'))).json().error).toMatch(/Überschneidung/);

    // Aneinander anschließend ist erlaubt (10:00 beginnt, wo 08:00–10:00 endet; 07:00–08:00 endet, wo es beginnt)
    expect((await post(ma, at('10:00'), at('11:00'))).statusCode).toBe(201);
    expect((await post(ma, at('07:00'), at('08:00'))).statusCode).toBe(201);

    // Andere Personen sind nicht betroffen
    expect((await post(chef, at('08:00'), at('10:00'))).statusCode).toBe(201);
    // Der Chef darf für den MA auch nicht doppelt buchen
    const maId = (await app.inject({ url: '/api/auth/me', headers: ma })).json().id;
    expect((await post(chef, at('09:00'), at('09:30'), { userId: maId })).statusCode).toBe(409);

    // Verschieben/Größe ändern (PATCH) wird ebenso geprüft – ohne sich selbst zu blockieren
    const e = first.json();
    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: ma, payload: { startedAt: at('09:30'), endedAt: at('10:30') } })).statusCode).toBe(409); // überschneidet 10:00–11:00
    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: ma, payload: { endedAt: at('09:30') } })).statusCode).toBe(200); // verkürzen ok
    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: ma, payload: { endedAt: at('10:00') } })).statusCode).toBe(200); // wieder bis 10:00 (sich selbst ignorieren)
    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: ma, payload: { description: 'nur Text' } })).statusCode).toBe(200);

    // Pause: beide Teile werden geprüft
    expect((await post(ma, at('13:00'), at('18:00'), { breakAt: at('15:00'), breakMinutes: 30 })).statusCode).toBe(201); // 13–15 und 15:30–18
    expect((await post(ma, at('15:00'), at('15:30'))).statusCode).toBe(201); // die Pause selbst ist frei buchbar
    const clash = await post(ma, at('19:00'), at('22:00'), { breakAt: at('20:00'), breakMinutes: 30 }); // frei
    expect(clash.statusCode).toBe(201);
    expect((await post(ma, at('18:30'), at('21:00'), { breakAt: at('19:30'), breakMinutes: 30 })).statusCode).toBe(409); // zweiter Teil kollidiert mit 19–20 / 20:30–22

    // Pause beim Bearbeiten teilen: ein Teil dürfte nicht mit fremden Zeiten kollidieren
    const big = (await post(ma, at('23:00'), `${'2027-10-05'}T00:30:00Z`)).json();
    expect(big.id).toBeTruthy();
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

describe('Abwesenheit „Sonstiges“', () => {
  it('braucht zwingend eine Begründung; Urlaub nicht', async () => {
    const ma = (await login('emp@t.de')).headers;
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/absences', headers: ma, payload: { startDate: '2027-09-06', endDate: '2027-09-06', ...payload } });
    const none = await post({ type: 'other' });
    expect(none.statusCode).toBe(400);
    expect(none.json().error).toMatch(/Begründung/);
    expect((await post({ type: 'other', note: '   ' })).statusCode).toBe(400); // nur Leerzeichen zählt nicht
    expect((await post({ type: 'other', note: 'ab' })).statusCode).toBe(400); // zu kurz
    const ok = await post({ type: 'other', note: '  Umzug  ' });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().note).toBe('Umzug'); // getrimmt gespeichert
    expect((await post({ type: 'vacation', startDate: '2027-09-08', endDate: '2027-09-08' })).statusCode).toBe(201); // Urlaub ohne Notiz
  });
});

describe('Monatskontingent (Sollzeit pro Monat)', () => {
  it('rechnet das Soll aus Monatsstunden – anteilig, mit Abwesenheit, bis heute und im Eintrittsmonat', async () => {
    const chef = (await login('admin@t.de')).headers;
    const created = await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'mon@t.de', name: 'Monatskraft', role: 'ma', state: 'NW', employmentStart: '2026-02-02', monthlyHours: 80, password: 'passwort-12345' } });
    expect(created.statusCode).toBe(201);
    const u = created.json();
    expect(u).toMatchObject({ weeklyHours: null, monthlyHours: 80 });

    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/2026`, headers: chef, payload: { days: 20 } });
    // 2 Urlaubstage (Mo/Di 09.–10.02.), 8 Std. Arbeit am 03.02.
    expect((await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-02-09', endDate: '2026-02-10' } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/api/time/entries', headers: chef, payload: { userId: u.id, startedAt: '2026-02-03T06:00:00Z', endedAt: '2026-02-03T14:30:00Z', breakAt: '2026-02-03T10:00:00Z', breakMinutes: 30 } })).statusCode).toBe(201);
    const ot = (through: string) => app.inject({ url: `/api/reports/overtime?userId=${u.id}&through=${through}`, headers: chef }).then((r) => r.json());

    // Februar 2026: 20 Arbeitstage, Soll 80 h, davon 2 Tage Urlaub → 80 × 18/20 = 72 h
    const feb = await ot('2026-02-27');
    expect(feb.months).toHaveLength(1);
    expect(feb.months[0]).toMatchObject({ month: '2026-02', workingDays: 20, absenceDays: 2, targetHours: 72, actualHours: 8, balanceHours: -64 });

    // laufender Monat zählt nur bis heute: bis 13.02. sind 10 Arbeitstage vorbei (davon 2 Urlaub) → 80/20 × 8 = 32 h
    expect((await ot('2026-02-13')).months[0].targetHours).toBe(32);

    // Folgemonat: voller Monat = 80 h Soll (März 2026 hat 22 Arbeitstage, je 80/22)
    const mar = await ot('2026-03-31');
    expect(mar.months.map((m: { month: string; targetHours: number }) => [m.month, m.targetHours])).toEqual([['2026-02', 72], ['2026-03', 80]]);
    expect(mar.balanceHours).toBe(8 - 72 - 80);

    // Eintrittsmonat mitten im Monat: Soll anteilig über die Arbeitstage ab Eintritt
    const mid = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'mid@t.de', name: 'Mitte', role: 'ma', state: 'NW', employmentStart: '2026-02-16', monthlyHours: 80, password: 'passwort-12345' } })).json();
    const m2 = (await app.inject({ url: `/api/reports/overtime?userId=${mid.id}&through=2026-02-27`, headers: chef })).json();
    expect(m2.months[0].targetHours).toBe(40); // 10 von 20 Arbeitstagen

    // Wechsel der Sollzeit: ab 01.03. Wochenstunden statt Monatskontingent
    const sw = await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { schedules: [{ validFrom: '2026-02-02', monthlyHours: 80 }, { validFrom: '2026-03-01', weeklyHours: 20 }] } });
    expect(sw.statusCode).toBe(200);
    expect(sw.json().weeklyHours).toBe(20); // heute gilt die Wochenstundenregel
    const mar2 = await ot('2026-03-31');
    expect(mar2.months[1].targetHours).toBe(22 * 4); // 22 Arbeitstage × 20/5
    expect(mar2.months[0].targetHours).toBe(72);

    // Genau eine Basis: beides oder keines ist ungültig
    const bad = (schedules: object[]) => app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { schedules } });
    expect((await bad([{ validFrom: '2026-02-02', weeklyHours: 40, monthlyHours: 80 }])).statusCode).toBe(400);
    expect((await bad([{ validFrom: '2026-02-02' }])).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'both@t.de', name: 'X', role: 'ma', state: 'NW', employmentStart: '2026-02-02', weeklyHours: 40, monthlyHours: 80, password: 'passwort-12345' } })).statusCode).toBe(400);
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
  it('Chef kann das eigene Bundesland ändern', async () => {
    const chef = (await login('admin@t.de')).headers;
    const me = (await app.inject({ url: '/api/auth/me', headers: chef })).json();
    const ok = await app.inject({ method: 'PATCH', url: `/api/users/${me.id}`, headers: chef, payload: { state: 'BE', active: true, role: 'chef' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().state).toBe('BE');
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
    const e = await app.inject({ method: 'POST', url: '/api/time/entries', headers: chef, payload: { userId: u.id, startedAt: '2026-01-12T07:00:00Z', endedAt: '2026-01-12T15:30:00Z', breakAt: '2026-01-12T11:00:00Z', breakMinutes: 30 } });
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
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { ...payload } });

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
    const e = (await app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { startedAt: '2027-04-05T08:00:00Z', endedAt: '2027-04-05T14:00:00Z' } })).json();
    const split = await app.inject({ method: 'PATCH', url: `/api/time/entries/${e.id}`, headers: ma, payload: { breakAt: '2027-04-05T12:00:00Z', breakMinutes: 45 } });
    expect(split.statusCode).toBe(200);
    const parts = split.json().parts;
    expect(parts).toHaveLength(2);
    expect(parts[0].id).toBe(e.id); // der Original-Eintrag wird der erste Teil
    expect(parts[0].endedAt).toBe('2027-04-05T12:00:00.000Z');
    expect(parts[1].startedAt).toBe('2027-04-05T12:45:00.000Z');
    expect(parts[1].endedAt).toBe('2027-04-05T14:00:00.000Z');
  });

  it('protokolliert Erstellt/Geändert (wann und von wem)', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const e = (await app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { startedAt: '2027-04-08T08:00:00Z', endedAt: '2027-04-08T09:00:00Z', description: 'Original' } })).json();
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
    const mk = (headers: typeof ma, day: string) =>
      app.inject({ method: 'POST', url: '/api/time/entries', headers, payload: { startedAt: `${day}T08:00:00Z`, endedAt: `${day}T09:00:00Z` } });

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
    const isoDaysAgo = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    let k = 0; // jede Buchung eine andere Stunde (keine Doppelbuchung)
    const mk = (n: number) => { const h = 6 + k++; const pad = (x: number) => String(x).padStart(2, '0'); return app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { startedAt: `${isoDaysAgo(n)}T${pad(h)}:00:00Z`, endedAt: `${isoDaysAgo(n)}T${pad(h + 1)}:00:00Z` } }); };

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


describe('Im Voraus erfassen', () => {
  it('Vorausgrenze: 0 = nur heute, N = heute + N Tage, null = unbegrenzt', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const inDays = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    let k = 0;
    const mk = (n: number) => { const h = String(6 + k++).padStart(2, '0'); return app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: { startedAt: `${inDays(n)}T${h}:00:00Z`, endedAt: `${inDays(n)}T${h}:30:00Z` } }); };
    const put = (p: object) => app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: p });
    const st = (await put({ futureDaysLimit: 0 })).json();
    expect(st.futureDaysLimit).toBe(0); expect(st.effectiveFutureUntil).toBe(inDays(0));
    const tomorrow = await mk(1);
    expect(tomorrow.statusCode).toBe(423); expect(tomorrow.json().error).toContain('im Voraus');
    expect((await mk(0)).statusCode).not.toBe(423);
    await put({ futureDaysLimit: 2 });
    expect((await mk(2)).statusCode).not.toBe(423);
    expect((await mk(3)).statusCode).toBe(423);
    await put({ futureDaysLimit: null });
    expect((await mk(30)).statusCode).not.toBe(423);
    expect((await put({ futureDaysLimit: -1 })).statusCode).toBe(400);
  });
});

describe('Bundesland der Firma als Standard', () => {
  it('Mitarbeiter ohne eigenes Bundesland folgen der Firma, eigene Werte bleiben', async () => {
    const chef = (await login('admin@t.de')).headers;
    const mk = async (email: string, state: string | null) =>
      (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email, name: email, role: 'ma', state, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } })).json();
    const follow = await mk('follow@t.de', null);
    await mk('own@t.de', 'NW');
    expect(follow.state).toBeNull();
    expect(follow.effectiveState).toBe('NW'); // Standard der Firma
    const preview = async (email: string) => {
      const h = (await login(email)).headers;
      return (await app.inject({ url: '/api/absences/preview?from=2027-01-06&to=2027-01-06&halfDay=false', headers: h })).json().days;
    };
    expect(await preview('follow@t.de')).toBe(1); // 6.1. ist in NW kein Feiertag

    const put = (companyState: string) => app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { companyState } });
    expect((await put('XX')).statusCode).toBe(400);
    expect((await put('BY')).json().companyState).toBe('BY');
    expect(await preview('follow@t.de')).toBe(0); // Heilige Drei Könige in BY
    expect(await preview('own@t.de')).toBe(1); // eigenes NW bleibt
    const me = (await app.inject({ url: '/api/auth/me', headers: (await login('follow@t.de')).headers })).json();
    expect(me.state).toBe('BY');
    await put('NW');
  });
});

describe('Pausenpflicht (Arbeitszeitgesetz) & Kontrolle', () => {
  const chefH = () => login('admin@t.de').then((r) => r.headers);
  const maH = () => login('emp@t.de').then((r) => r.headers);
  const post = (headers: { cookie: string }, payload: object) => app.inject({ method: 'POST', url: '/api/time/entries', headers, payload });

  it('lehnt mehr als 6 Stunden am Stück ohne Pause ab – mit Pause geht es', async () => {
    const ma = await maH();
    const no = await post(ma, { startedAt: '2027-06-01T06:00:00Z', endedAt: '2027-06-01T13:30:00Z' }); // 7,5 h
    expect(no.statusCode).toBe(422);
    expect(no.json().error).toMatch(/Pause/);
    expect((await post(ma, { startedAt: '2027-06-01T06:00:00Z', endedAt: '2027-06-01T12:00:00Z' })).statusCode).toBe(201); // genau 6 h ist erlaubt
    // direkt anschließend weiterarbeiten = 6 h + 2 h am Stück → Fehler; mit 30 Min. Lücke geht es
    expect((await post(ma, { startedAt: '2027-06-01T12:00:00Z', endedAt: '2027-06-01T14:00:00Z' })).statusCode).toBe(422);
    const ok = await post(ma, { startedAt: '2027-06-01T12:30:00Z', endedAt: '2027-06-01T14:00:00Z' });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().warnings).toEqual([]); // 7,5 h Arbeit, 30 Min. Pause: in Ordnung
  });

  it('meldet zu kurze Pausen und Überschreitung von 10 Stunden als Hinweis; Chef sieht alle, MA nur eigene', async () => {
    const ma = await maH();
    const chef = await chefH();
    // 7 h Arbeit, nur 20 Min. Pause → wird nicht gespeichert (gesetzlich 30 Min.)
    const short = await post(ma, { startedAt: '2027-10-02T06:00:00Z', endedAt: '2027-10-02T13:20:00Z', breakAt: '2027-10-02T09:00:00Z', breakMinutes: 20 });
    expect(short.statusCode).toBe(422); expect(short.json().code).toBe('break_required');
    // über 10 h (mit ausreichender Pause) → gespeichert, aber Hinweis
    const r = await post(ma, { startedAt: '2027-10-02T06:00:00Z', endedAt: '2027-10-02T18:00:00Z', breaks: [{ at: '2027-10-02T09:30:00Z', minutes: 30 }, { at: '2027-10-02T14:00:00Z', minutes: 30 }] });
    expect(r.statusCode).toBe(201);
    expect(r.json().warnings[0]).toMatch(/10 Stunden/);
    const all = (await app.inject({ url: '/api/compliance?from=2027-10-01&to=2027-10-30', headers: chef })).json();
    const codes = all.issues.map((i: { code: string; userName: string }) => `${i.userName}:${i.code}`);
    expect(codes).toContain('Mitarbeiter:max_hours');
    const own = (await app.inject({ url: '/api/compliance?from=2027-10-01&to=2027-10-30', headers: ma })).json();
    expect(own.issues.every((i: { userName: string }) => i.userName === 'Mitarbeiter')).toBe(true);
    const me = (await app.inject({ url: '/api/auth/me', headers: chef })).json();
    expect((await app.inject({ url: `/api/compliance?userId=${me.id}`, headers: ma })).statusCode).toBe(403);
  });

  it('Verschieben/Ändern: eine zu kurze Pause (unter 30 Min. bei über 6 h) wird abgelehnt', async () => {
    const ma = await maH();
    const a = (await post(ma, { startedAt: '2027-12-06T06:00:00Z', endedAt: '2027-12-06T10:00:00Z' })).json();
    const b = (await post(ma, { startedAt: '2027-12-06T10:30:00Z', endedAt: '2027-12-06T14:30:00Z' })).json();
    expect(b.id).toBeTruthy();
    // zweiten Block auf 15 Min. Pause heranschieben → 422
    const mv = await app.inject({ method: 'PATCH', url: `/api/time/entries/${b.id}`, headers: ma, payload: { startedAt: '2027-12-06T10:15:00Z', endedAt: '2027-12-06T14:15:00Z' } });
    expect(mv.statusCode).toBe(422); expect(mv.json().code).toBe('break_required');
    expect(mv.json().error).toMatch(/mindestens 30 Minuten/);
    // 30 Min. bleiben erlaubt
    expect((await app.inject({ method: 'PATCH', url: `/api/time/entries/${b.id}`, headers: ma, payload: { startedAt: '2027-12-06T10:30:00Z', endedAt: '2027-12-06T14:00:00Z' } })).statusCode).toBe(200);
    expect(a.id).toBeTruthy();
  });

  it('mehrere Pausen: n Pausen ergeben n + 1 Einträge', async () => {
    const ma = await maH();
    const r = await post(ma, {
      startedAt: '2027-11-02T06:00:00Z', endedAt: '2027-11-02T18:00:00Z',
      breaks: [{ at: '2027-11-02T10:00:00Z', minutes: 30 }, { at: '2027-11-02T14:00:00Z', minutes: 30 }],
    });
    expect(r.statusCode).toBe(201);
    const parts = r.json().parts;
    expect(parts).toHaveLength(3);
    expect(parts[1].startedAt).toBe('2027-11-02T10:30:00.000Z');
    expect(parts[2].endedAt).toBe('2027-11-02T18:00:00.000Z');
    // 11 h Arbeit, 60 Min. Pause: Pause reicht, aber über 10 h → Hinweis
    expect(r.json().warnings.join()).toMatch(/10 Stunden/);
    // eine Pause allein reicht bei 9 h am Stück nach der Pause nicht
    expect((await post(ma, { startedAt: '2027-11-03T06:00:00Z', endedAt: '2027-11-03T17:00:00Z', breaks: [{ at: '2027-11-03T09:00:00Z', minutes: 30 }] })).statusCode).toBe(422);
    // falsche Reihenfolge/Überlappung
    expect((await post(ma, { startedAt: '2027-11-04T06:00:00Z', endedAt: '2027-11-04T14:00:00Z', breaks: [{ at: '2027-11-04T09:00:00Z', minutes: 60 }, { at: '2027-11-04T09:30:00Z', minutes: 15 }] })).statusCode).toBe(400);
  });

  it('erkennt zu kurze Ruhezeit zwischen zwei Tagen', async () => {
    const chef = await chefH();
    const mk = (s: string, e: string) => post(chef, { userId: undefined, startedAt: s, endedAt: e });
    expect((await mk('2027-07-05T14:00:00Z', '2027-07-05T19:00:00Z')).statusCode).toBe(201); // bis 21:00 Berlin
    expect((await mk('2027-07-06T03:30:00Z', '2027-07-06T07:30:00Z')).statusCode).toBe(201); // ab 05:30 Berlin
    const r = (await app.inject({ url: '/api/compliance?from=2027-07-01&to=2027-07-31', headers: chef })).json();
    expect(r.issues.some((i: { code: string; date: string }) => i.code === 'rest_short' && i.date === '2027-07-06')).toBe(true);
  });

  it('Teamübersicht nur für den Chef – mit Überstunden, Resturlaub und Hinweisen', async () => {
    const chef = await chefH();
    expect((await app.inject({ url: '/api/overview/team', headers: await maH() })).statusCode).toBe(403);
    const r = (await app.inject({ url: '/api/overview/team', headers: chef })).json();
    expect(r.users.length).toBeGreaterThan(0);
    const u = r.users[0];
    expect(u).toHaveProperty('overtime.balanceHours');
    expect(u).toHaveProperty('vacation.remaining');
    expect(u).toHaveProperty('sickNotesMissing');
    expect(u).toHaveProperty('issueCount');
  });

  it('Teamkalender: Kollegen sehen Krank nur als „abwesend“, der Chef sieht die Art', async () => {
    const chef = await chefH();
    const ma = await maH();
    const empId = (await app.inject({ url: '/api/auth/me', headers: ma })).json().id;
    const created = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: empId, type: 'sick', startDate: '2027-08-02', endDate: '2027-08-02' } });
    expect(created.statusCode).toBe(201);
    const cal = (h: { cookie: string }) => app.inject({ url: '/api/absences/team?from=2027-08-01&to=2027-08-31', headers: h }).then((r) => r.json());
    expect((await cal(chef))[0].type).toBe('sick');
    expect((await cal(ma))[0].type).toBe('sick'); // die Person selbst sieht es
    expect((await cal((await login('chef@t.de')).headers))[0].type).toBe('sick'); // andere Chefin sieht es ebenfalls
    // ein anderer Mitarbeiter sieht nur „abwesend“ (type other), ohne Hinweis auf Krankheit
    await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'kollege@t.de', name: 'Kollege', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } });
    const seen = await cal((await login('kollege@t.de')).headers);
    expect(seen[0].type).toBe('other');
    expect(JSON.stringify(seen)).not.toMatch(/"type":"sick"/);
  });
});

describe('Robustheit', () => {
  it('doppelte E-Mail beim Ändern = 409, unbekannter Benutzer = 404, erfundenes Datum = 400', async () => {
    const chef = (await login('admin@t.de')).headers;
    const a = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'dup1@t.de', name: 'D1', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } })).json();
    await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'dup2@t.de', name: 'D2', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } });
    expect((await app.inject({ method: 'PATCH', url: `/api/users/${a.id}`, headers: chef, payload: { email: 'dup2@t.de' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PUT', url: '/api/users/00000000-0000-4000-8000-000000000000/entitlements/2027', headers: chef, payload: { days: 30 } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: a.id, type: 'vacation', startDate: '2027-02-30', endDate: '2027-02-30' } })).statusCode).toBe(400);
  });

  it('Passwortwechsel beendet andere Sitzungen; Urlaubstage werden nach neuem betrieblichen freien Tag neu gerechnet', async () => {
    const chef = (await login('admin@t.de')).headers;
    // zwei Sitzungen derselben Person
    const mk = async () => (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'kollege@t.de', password: 'passwort-12345' } })).headers['set-cookie'] as string;
    const s1 = { cookie: (await mk()).split(';')[0]! };
    const s2 = { cookie: (await mk()).split(';')[0]! };
    expect((await app.inject({ url: '/api/auth/me', headers: s1 })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/auth/password', headers: s2, payload: { current: 'passwort-12345', next: 'neues-passwort-123' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', headers: s1 })).statusCode).toBe(401); // alte Sitzung beendet
    expect((await app.inject({ url: '/api/auth/me', headers: s2 })).statusCode).toBe(200); // aktuelle bleibt

    const id = (await app.inject({ url: '/api/auth/me', headers: s2 })).json().id;
    await app.inject({ method: 'PUT', url: `/api/users/${id}/entitlements/2028`, headers: chef, payload: { days: 30 } });
    const abs = (await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: id, type: 'vacation', startDate: '2028-03-06', endDate: '2028-03-08' } })).json();
    expect(abs.days).toBe(3);
    const h = (await app.inject({ method: 'POST', url: '/api/holidays/company', headers: chef, payload: { date: '2028-03-07', name: 'Betriebsausflug' } })).json();
    expect((await app.inject({ url: `/api/absences/balance?year=2028&userId=${id}`, headers: chef })).json().taken).toBe(2); // 7.3. zählt nicht mehr
    await app.inject({ method: 'DELETE', url: `/api/holidays/company/${h.id}`, headers: chef });
    expect((await app.inject({ url: `/api/absences/balance?year=2028&userId=${id}`, headers: chef })).json().taken).toBe(3);
  });
});

describe('Gleichzeitige Anträge', () => {
  it('zwei gleichzeitige Urlaubsanträge überbuchen das Kontingent nicht', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const meId = (await app.inject({ url: '/api/auth/me', headers: ma })).json().id;
    await app.inject({ method: 'PUT', url: `/api/users/${meId}/entitlements/2029`, headers: chef, payload: { days: 3 } });
    const mk = (s: string) => app.inject({ method: 'POST', url: '/api/absences', headers: ma, payload: { type: 'vacation', startDate: s, endDate: s } });
    const res = await Promise.all(['2029-05-14', '2029-05-15', '2029-05-16', '2029-05-17', '2029-05-18'].map(mk));
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(3); // Kontingent 3
  });
});

describe('Krank während Urlaub', () => {
  it('Urlaub wird für die Krankheitstage zurückgenommen (geteilt, gekürzt, storniert) und gutgeschrieben', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'sickvac@t.de', name: 'SV', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } })).json();
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/2030`, headers: chef, payload: { days: 30 } });
    const vac = (s: string, e: string) => app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: s, endDate: e } });
    const sick = (s: string, e: string) => app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'sick', startDate: s, endDate: e } });
    const list = async () => (await app.inject({ url: `/api/absences?year=2030&userId=${u.id}`, headers: chef })).json().filter((a: { type: string; status: string }) => a.type === 'vacation' && a.status === 'approved').map((a: { startDate: string; endDate: string; days: number }) => `${a.startDate}..${a.endDate}:${a.days}`).sort();
    const taken = async () => (await app.inject({ url: `/api/absences/balance?year=2030&userId=${u.id}`, headers: chef })).json().taken;

    expect((await vac('2030-06-03', '2030-06-07')).statusCode).toBe(201); // Mo–Fr, 5 Tage
    expect(await taken()).toBe(5);
    // Krank mittendrin (Mi) → zwei Teile, 1 Tag gutgeschrieben
    const r = await sick('2030-06-05', '2030-06-05');
    expect(r.statusCode).toBe(201);
    expect(r.json().adjusted).toMatchObject([{ action: 'split', freedDays: 1 }]);
    expect(await list()).toEqual(['2030-06-03..2030-06-04:2', '2030-06-06..2030-06-07:2']);
    expect(await taken()).toBe(4);
    // Krank am Anfang des zweiten Teils → gekürzt
    const r2 = await sick('2030-06-06', '2030-06-06');
    expect(r2.json().adjusted[0].action).toBe('shortened');
    expect(await list()).toEqual(['2030-06-03..2030-06-04:2', '2030-06-07..2030-06-07:1']);
    // Krank über den Rest → ganz storniert
    const r3 = await sick('2030-06-07', '2030-06-10');
    expect(r3.json().adjusted[0].action).toBe('cancelled');
    expect(await taken()).toBe(2);
    // Krank + Krank überschneidet sich weiterhin nicht
    expect((await sick('2030-06-05', '2030-06-05')).statusCode).toBe(409);
    // Vorschau weist auf den Urlaub hin
    expect((await app.inject({ url: `/api/absences/preview?from=2030-06-03&to=2030-06-04&halfDay=false&userId=${u.id}`, headers: chef })).json().overlapDays).toBe(2);
  });
});

describe('Chef trägt für Mitarbeiter ein (Nachträge)', () => {
  it('Urlaub in der Vergangenheit ohne Anspruch: wird eingetragen, genehmigt und mindert das Konto; Mitarbeiter bleiben begrenzt', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const meId = (await app.inject({ url: '/api/auth/me', headers: ma })).json().id;
    const r = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: meId, type: 'vacation', startDate: '2024-08-05', endDate: '2024-08-09' } });
    expect(r.statusCode).toBe(201);
    expect(r.json().status).toBe('approved');
    const bal = (await app.inject({ url: `/api/absences/balance?year=2024&userId=${meId}`, headers: chef })).json();
    expect(bal.taken).toBe(5);
    expect(bal.remaining).toBe(-5); // kein Anspruch hinterlegt → Minus als Hinweis
    // der Mitarbeiter selbst darf ohne Kontingent nicht
    expect((await app.inject({ method: 'POST', url: '/api/absences', headers: ma, payload: { type: 'vacation', startDate: '2024-09-02', endDate: '2024-09-02' } })).statusCode).toBe(400);
  });
});

describe('App-Anmeldung (Bearer-Token)', () => {
  it('Token-Login, Zugriff per Authorization-Header, Sitzungen verwalten, Abmelden', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/token', payload: { email: 'emp@t.de', password: 'passwort-12345', deviceName: 'iPhone Test' } });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ tokenType: 'Bearer', user: { email: 'emp@t.de', role: 'ma' } });
    expect(r.headers['set-cookie']).toBeUndefined(); // kein Cookie für Apps
    expect(r.headers['cache-control']).toBe('no-store');
    const bearer = { authorization: `Bearer ${body.token}` };
    expect((await app.inject({ url: '/api/auth/me', headers: bearer })).json().email).toBe('emp@t.de');
    expect((await app.inject({ url: '/api/auth/me', headers: { authorization: 'Bearer falsch' } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/users', headers: bearer })).statusCode).toBe(200);

    const list = (await app.inject({ url: '/api/auth/sessions', headers: bearer })).json();
    const mine = list.find((s: { current: boolean }) => s.current);
    expect(mine).toMatchObject({ kind: 'app', label: 'iPhone Test' });
    expect(JSON.stringify(list)).not.toContain(body.token); // das Token selbst steht nirgends

    // Chef-Rechte gelten auch per Token nicht für MA
    expect((await app.inject({ url: '/api/overview/team', headers: bearer })).statusCode).toBe(403);

    // zweite Sitzung anlegen, dann über die erste beenden
    const t2 = (await app.inject({ method: 'POST', url: '/api/auth/token', payload: { email: 'emp@t.de', password: 'passwort-12345' } })).json().token;
    const other = (await app.inject({ url: '/api/auth/sessions', headers: bearer })).json().find((s: { current: boolean; kind: string }) => !s.current && s.kind === 'app');
    expect((await app.inject({ method: 'DELETE', url: `/api/auth/sessions/${other.id}`, headers: bearer })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', headers: { authorization: `Bearer ${t2}` } })).statusCode).toBe(401);

    // Abmelden macht das Token ungültig
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout', headers: bearer })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', headers: bearer })).statusCode).toBe(401);
  });

  it('sperrt eine E-Mail-Adresse nach 5 Fehlversuchen kurz – auch bei unbekannten Adressen (kein Rückschluss)', async () => {
    const attempt = (email: string, password: string) => app.inject({ method: 'POST', url: '/api/auth/token', payload: { email, password } });
    for (let i = 0; i < 5; i++) expect((await attempt('niemand@t.de', 'falsch')).statusCode).toBe(401);
    expect((await attempt('niemand@t.de', 'falsch')).statusCode).toBe(429);
    // eine andere Adresse ist nicht betroffen
    expect((await attempt('emp@t.de', 'passwort-12345')).statusCode).toBe(200);
  });
});

describe('Teilzeit: individuelle Arbeitstage (z. B. nur Di–Fr)', () => {
  const chefH = () => login('admin@t.de').then((r) => r.headers);
  const mkUser = async (email: string, extra: object = {}) =>
    (await app.inject({ method: 'POST', url: '/api/users', headers: await chefH(), payload: { email, name: email.split('@')[0], role: 'ma', state: null, employmentStart: '2026-02-02', weeklyHours: 32, workdays: '2345', password: 'passwort-12345', ...extra } })).json();
  const preview = async (id: string, from: string, to: string) =>
    (await app.inject({ url: `/api/absences/preview?from=${from}&to=${to}&halfDay=false&userId=${id}`, headers: await chefH() })).json();

  it('speichert Arbeitstage (normalisiert), liefert sie in /users, /schedules und /users/workdays (auch für Mitarbeiter, ohne Stunden)', async () => {
    const u = await mkUser('tz1@t.de', { workdays: '5432' });
    expect(u).toMatchObject({ workdays: '2345', workdaysLabel: 'Di–Fr', weeklyHours: 32 });
    const bad = await app.inject({ method: 'POST', url: '/api/users', headers: await chefH(), payload: { email: 'tz-bad@t.de', name: 'x', role: 'ma', state: null, employmentStart: '2026-02-02', weeklyHours: 32, workdays: '08', password: 'passwort-12345' } });
    expect(bad.statusCode).toBe(400);
    const sch = (await app.inject({ url: `/api/users/${u.id}/schedules`, headers: await chefH() })).json();
    expect(sch[0].workdays).toBe('2345');
    // Standard bleibt Mo–Fr
    expect((await mkUser('tz-default@t.de', { workdays: undefined })).workdays).toBe('12345');

    const ma = (await login('emp@t.de')).headers;
    const wd = (await app.inject({ url: '/api/users/workdays', headers: ma })).json();
    const mine = wd.find((x: { userId: string }) => x.userId === u.id);
    expect(mine.schedule[0]).toEqual({ validFrom: '2026-02-02', workdays: '2345', vacationWeekdays: null });
    expect(JSON.stringify(wd)).not.toMatch(/weeklyHours|monthlyHours/); // nur Wochentage, keine Stunden
    expect((await app.inject({ url: '/api/users/workdays' })).statusCode).toBe(401);
  });

  it('zählt Urlaub nur an eigenen Arbeitstagen: 1 Woche = 4 Tage, 3 Wochen = 12 statt 15; Feiertage nur wenn Arbeitstag', async () => {
    const u = await mkUser('tz2@t.de');
    const chef = await chefH();
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/2031`, headers: chef, payload: { days: 24 } });
    const week = await preview(u.id, '2031-03-03', '2031-03-07'); // Mo–Fr
    expect(week).toMatchObject({ days: 4, workdays: '2345', workdaysLabel: 'Di–Fr' });
    expect((await preview(u.id, '2031-03-03', '2031-03-21')).days).toBe(12);
    // Ostern 2031: Karfreitag 11.4. (Fr = Arbeitstag, zählt nicht mit), Ostermontag 14.4. (Mo = ohnehin frei, wird nicht aufgeführt)
    const easter = await preview(u.id, '2031-04-07', '2031-04-18');
    expect(easter.days).toBe(7);
    expect(easter.holidays.map((h: { name: string }) => h.name)).toEqual(['Karfreitag']);

    const vac = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2031-03-03', endDate: '2031-03-21' } });
    expect(vac.json().days).toBe(12);
    const bal = (await app.inject({ url: `/api/absences/balance?year=2031&userId=${u.id}`, headers: chef })).json();
    expect(bal).toMatchObject({ entitlement: 24, taken: 12, remaining: 12 });
    // nur ein freier Tag (Montag) = kein Arbeitstag
    expect((await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2031-03-31', endDate: '2031-03-31' } })).statusCode).toBe(400);

    // Arbeitstage ändern → Urlaubstage werden neu gerechnet (Vollzeit: 15)
    expect((await app.inject({ method: 'PUT', url: `/api/users/${u.id}/schedules/2031-01-01`, headers: chef, payload: { weeklyHours: 40, workdays: '12345' } })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/absences/balance?year=2031&userId=${u.id}`, headers: chef })).json().taken).toBe(15);
  });

  it('Überstunden: Soll nur an Arbeitstagen (Wochenstunden ÷ Arbeitstage); Arbeit an einem freien Tag gibt Plusstunden', async () => {
    const chef = await chefH();
    const u = await mkUser('tz3@t.de'); // 32 h, Di–Fr → 8 h pro Arbeitstag
    await app.inject({ method: 'POST', url: '/api/time/entries', headers: chef, payload: { userId: u.id, startedAt: '2026-02-09T08:00:00Z', endedAt: '2026-02-09T16:30:00Z', breaks: [{ at: '2026-02-09T12:00:00Z', minutes: 30 }] } }); // Montag, 8 h
    await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-02-10', endDate: '2026-02-13' } }); // Di–Fr
    const ot = (await app.inject({ url: `/api/reports/overtime?userId=${u.id}`, headers: chef })).json();
    const feb = ot.months.find((m: { month: string }) => m.month === '2026-02');
    expect(feb).toMatchObject({ workingDays: 16, absenceDays: 4, targetHours: 96, actualHours: 8 }); // 16 × 8 h − 4 Urlaubstage × 8 h
    expect(feb.balanceHours).toBe(-88);

    // Monatskontingent: 80 h auf die 16 Arbeitstage des Februars verteilt
    const m = await mkUser('tz4@t.de', { weeklyHours: undefined, monthlyHours: 80 });
    const otm = (await app.inject({ url: `/api/reports/overtime?userId=${m.id}`, headers: chef })).json();
    expect(otm.months.find((x: { month: string }) => x.month === '2026-02')).toMatchObject({ workingDays: 16, targetHours: 80 });
  });

  it('Krank statt Urlaub: Krankheitstage ersetzen Urlaub nur an Arbeitstagen, Tage werden gutgeschrieben; AU-Phasen laufen über freie Tage hinweg', async () => {
    const chef = await chefH();
    const u = await mkUser('tz5@t.de');
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/2031`, headers: chef, payload: { days: 24 } });
    const abs = (body: object) => app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, ...body } });
    expect((await abs({ type: 'vacation', startDate: '2031-06-03', endDate: '2031-06-06' })).json().days).toBe(4); // Di–Fr
    const sick = await abs({ type: 'sick', startDate: '2031-06-04', endDate: '2031-06-05' }); // Mi–Do
    expect(sick.statusCode).toBe(201);
    expect(sick.json().days).toBe(2);
    expect(sick.json().adjusted).toMatchObject([{ action: 'split', freedDays: 2 }]);
    const list = (await app.inject({ url: `/api/absences?year=2031&userId=${u.id}`, headers: chef })).json() as { type: string; status: string; startDate: string; days: number }[];
    const vac = list.filter((a) => a.type === 'vacation' && a.status === 'approved').map((a) => `${a.startDate}:${a.days}`).sort();
    expect(vac).toEqual(['2031-06-03:1', '2031-06-06:1']);
    expect((await app.inject({ url: `/api/absences/balance?year=2031&userId=${u.id}`, headers: chef })).json().taken).toBe(2); // nur der Rest-Urlaub zählt
    // Krankmeldung nur an einem freien Tag (Montag) enthält keinen Arbeitstag
    expect((await abs({ type: 'sick', startDate: '2031-06-09', endDate: '2031-06-09' })).statusCode).toBe(400);

    // Fr 13.6. und Di 17.6. (Montag dazwischen ist frei) = EINE Krankheit von 5 Kalendertagen → AU nötig (Schwelle 3)
    await abs({ type: 'sick', startDate: '2031-06-13', endDate: '2031-06-13' });
    await abs({ type: 'sick', startDate: '2031-06-17', endDate: '2031-06-17' });
    const todo = (await app.inject({ url: '/api/absences/sick-notes', headers: chef })).json() as { userId: string; start: string; end: string; calendarDays: number }[];
    expect(todo.find((t) => t.userId === u.id && t.start === '2031-06-13')).toMatchObject({ end: '2031-06-17', calendarDays: 5 });
  });
});

describe('Maschinenlesbare Fehlercodes', () => {
  it('jede Fehlerantwort hat error (Text) und code; spezifische Codes für die wichtigen Fälle', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const code = async (res: Promise<{ statusCode: number; json: () => { error: string; code: string } }>) => { const r = await res; const j = r.json(); expect(typeof j.error).toBe('string'); return `${r.statusCode}:${j.code}`; };
    const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, headers: object | undefined, payload?: object) => app.inject({ method, url, headers: headers as { cookie: string }, payload });

    expect(await code(call('GET', '/api/users', undefined))).toBe('401:unauthorized');
    expect(await code(call('GET', '/api/overview/team', ma))).toBe('403:forbidden');
    expect(await code(call('PATCH', '/api/clients/00000000-0000-4000-8000-000000000000', chef, { name: 'x' }))).toBe('404:not_found');
    expect(await code(call('POST', '/api/absences', ma, { startDate: 'kaputt', endDate: 'kaputt' }))).toBe('400:validation');
    expect(await code(call('POST', '/api/auth/token', undefined, { email: 'emp@t.de', password: 'falsch' }))).toBe('401:invalid_credentials');
    expect(await code(call('POST', '/api/time/entries', ma, { startedAt: '2031-09-01T06:00:00Z', endedAt: '2031-09-01T14:00:00Z' }))).toBe('422:break_required');
    expect(await code(call('POST', '/api/absences', ma, { type: 'other', startDate: '2031-09-02', endDate: '2031-09-02' }))).toBe('400:reason_required');
    expect(await code(call('POST', '/api/absences', ma, { type: 'vacation', startDate: '2031-10-01', endDate: '2032-01-05' }))).toBe('400:year_boundary');
    expect(await code(call('POST', '/api/users', chef, { email: 'emp@t.de', name: 'x', role: 'ma', state: null, employmentStart: '2026-01-05', password: 'passwort-12345' }))).toBe('409:email_taken');
    expect(await code(call('POST', '/api/clients', chef, { name: '' }))).toBe('400:validation');
    // Zeitüberschneidung
    expect((await call('POST', '/api/time/entries', ma, { startedAt: '2031-09-03T08:00:00Z', endedAt: '2031-09-03T10:00:00Z' })).statusCode).toBe(201);
    expect(await code(call('POST', '/api/time/entries', ma, { startedAt: '2031-09-03T09:00:00Z', endedAt: '2031-09-03T11:00:00Z' }))).toBe('409:time_overlap');
    // Sperre
    await call('PUT', '/api/settings', chef, { pastDaysLimit: 0 });
    const old = new Date(Date.now() - 20 * 86_400_000);
    expect(await code(call('POST', '/api/time/entries', ma, { startedAt: new Date(old.setHours(9, 0, 0, 0)).toISOString(), endedAt: new Date(old.setHours(10, 0, 0, 0)).toISOString() }))).toBe('423:period_locked');
    await call('PUT', '/api/settings', chef, { pastDaysLimit: null });
  });

  it('Einstellungen werden zwischengespeichert, aber nach jeder Änderung sofort neu gelesen', async () => {
    const chef = (await login('admin@t.de')).headers;
    const get = async () => (await app.inject({ url: '/api/settings', headers: chef })).json();
    const before = await get();
    expect((await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { companyName: 'Cache-Test GmbH' } })).statusCode).toBe(200);
    expect((await get()).companyName).toBe('Cache-Test GmbH');
    await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { companyName: before.companyName } });
    expect((await get()).companyName).toBe(before.companyName);
  });
});

describe('API-Vertrag: echte Antworten entsprechen den gemeinsamen Typen (@pause-zeit/shared)', () => {
  it('prüft die wichtigsten Antworten gegen die Zod-Schemas der Oberfläche', async () => {
    const chef = (await login('admin@t.de')).headers;
    const get = async (url: string) => { const r = await app.inject({ url, headers: chef }); expect(r.statusCode, url).toBe(200); return r.json(); };
    const list = <T extends z.ZodType>(schema: T, data: unknown, what: string) => { const arr = data as unknown[]; expect(Array.isArray(arr), what).toBe(true); expect(arr.length, `${what}: Beispieldaten fehlen`).toBeGreaterThan(0); arr.forEach((x) => schema.parse(x)); };

    meSchema.parse(await get('/api/auth/me'));
    const users = await get('/api/users');
    list(userSchema, users, 'users');
    const uid = users.find((u: { email: string }) => u.email === 'tz3@t.de').id; // Person mit Sollzeit, Zeiten und Urlaub aus den vorherigen Tests
    list(scheduleSchema, await get(`/api/users/${uid}/schedules`), 'schedules');
    list(userWorkdaysSchema, await get('/api/users/workdays'), 'workdays');
    settingsSchema.parse(await get('/api/settings'));
    z.object({ items: z.array(clientSchema), total: z.number(), hasMore: z.boolean() }).parse(await get('/api/clients?limit=5'));
    list(serviceSchema, await get(`/api/clients/${(await app.inject({ url: '/api/clients?limit=1', headers: (await login('admin@t.de')).headers })).json().items[0].id}/services`), 'services');
    list(recentTargetSchema, await get('/api/clients/recent'), 'recent');
    list(entrySchema, await get('/api/time/entries?from=2026-01-01T00:00:00Z&to=2032-01-01T00:00:00Z&userId=' + uid), 'entries');
    list(absenceSchema, await get('/api/absences?all=true'), 'absences');
    list(sickTodoSchema, await get('/api/absences/sick-notes'), 'sick-notes');
    list(absenceSchema.pick({ id: true, userId: true, userName: true, startDate: true, endDate: true, halfDay: true, status: true, type: true }), await get('/api/absences/team?from=2026-01-01&to=2031-12-31'), 'team');
    balanceSchema.parse(await get(`/api/absences/balance?year=2027&userId=${uid}`));
    absencePreviewSchema.parse(await get(`/api/absences/preview?from=2027-03-01&to=2027-03-05&halfDay=false&userId=${uid}`));
    overtimeSchema.parse(await get(`/api/reports/overtime?userId=${uid}`));
    z.object({ groups: z.array(groupSchema), totals: z.object({ hours: z.number() }) }).parse(await get('/api/reports/summary?from=2026-01-01&to=2031-12-31&groupBy=client'));
    z.object({ from: z.string(), to: z.string(), issues: z.array(complianceIssueSchema) }).parse(await get('/api/compliance?from=2026-01-01&to=2031-12-31'));
    teamOverviewSchema.parse(await get('/api/overview/team'));
    list(holidaySchema, await get('/api/holidays?year=2027'), 'holidays');
    list(stateInfoSchema, await get('/api/states'), 'states');
    list(sessionInfoSchema, await get('/api/auth/sessions'), 'sessions');
    list(entitlementSchema, await get(`/api/users/${uid}/entitlements`), 'entitlements');
  });

  it('Fehlerantworten haben immer { error, code }', async () => {
    for (const r of [
      await app.inject({ url: '/api/users' }),
      await app.inject({ url: '/api/overview/team', headers: (await login('emp@t.de')).headers }),
      await app.inject({ method: 'POST', url: '/api/auth/token', payload: { email: 'x@t.de', password: 'y' } }),
      await app.inject({ method: 'POST', url: '/api/absences', headers: (await login('emp@t.de')).headers, payload: {} }),
    ]) apiErrorSchema.parse(r.json());
  });
});

describe('Urlaubsanspruch: neue Jahre automatisch, Resturlaub wird übernommen', () => {
  it('schreibt Anspruch fort und überträgt den Resturlaub kettenweise; gespeicherte Jahre überschreiben die Automatik', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'auto-ent@t.de', name: 'Auto Ent', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345', vacationDays: 30 } })).json();
    const y = new Date().getFullYear();
    // Kein Anspruch fürs Folgejahr gepflegt, trotzdem vorhanden: 30 + Übertrag (nichts genommen → 30)
    const next = (await app.inject({ url: `/api/absences/balance?year=${y + 1}&userId=${u.id}`, headers: chef })).json();
    expect(next).toMatchObject({ entitlement: 30, carryover: 30, remaining: 60 });
    // Zwei Jahre weiter: Kette
    const later = (await app.inject({ url: `/api/absences/balance?year=${y + 2}&userId=${u.id}`, headers: chef })).json();
    expect(later).toMatchObject({ entitlement: 30, carryover: 60 });
    // Die Liste zeigt nur bis zum laufenden Jahr, keine zukünftigen Jahre
    const list = (await app.inject({ url: `/api/users/${u.id}/entitlements`, headers: chef })).json();
    expect(list.every((e: { year: number }) => e.year <= y)).toBe(true);
    // Manuell festgelegtes Jahr gewinnt
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/${y + 1}`, headers: chef, payload: { days: 28, carryover: 5 } });
    expect((await app.inject({ url: `/api/absences/balance?year=${y + 1}&userId=${u.id}`, headers: chef })).json()).toMatchObject({ entitlement: 28, carryover: 5 });
    expect((await app.inject({ url: `/api/absences/balance?year=${y + 2}&userId=${u.id}`, headers: chef })).json()).toMatchObject({ entitlement: 28, carryover: 33 });
  });
});

describe('Mitarbeiter löschen', () => {
  it('löscht samt Daten, nur Chef', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'del@t.de', name: 'Del Me', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } })).json();
    await app.inject({ method: 'POST', url: '/api/time/entries', headers: chef, payload: { userId: u.id, startedAt: '2026-01-12T07:00:00Z', endedAt: '2026-01-12T11:00:00Z' } });
    await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-02-09', endDate: '2026-02-10' } });
    const emp = (await login('emp@t.de')).headers;
    expect((await app.inject({ method: 'DELETE', url: `/api/users/${u.id}`, headers: emp })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/users/${u.id}`, headers: chef })).statusCode).toBe(200);
    const list = (await app.inject({ url: '/api/users', headers: chef })).json();
    expect(list.some((x: { id: string }) => x.id === u.id)).toBe(false);
    expect((await app.inject({ method: 'DELETE', url: `/api/users/${u.id}`, headers: chef })).statusCode).toBe(404);
  });
});

describe('Inaktiv, archiviert, gelöscht', () => {
  it('inaktiv: nicht anmeldbar, aber weiter in Listen; archiviert: aus Listen weg, nicht anmeldbar, wiederherstellbar', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'arch@t.de', name: 'Arch Ive', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } })).json();
    const inTeam = async () => ((await app.inject({ url: '/api/overview/team', headers: chef })).json().users as { id: string }[]).some((x) => x.id === u.id);
    const attempt = async () => (await app.inject({ method: 'POST', url: '/api/auth/token', payload: { email: 'arch@t.de', password: 'passwort-12345' } })).statusCode;
    expect(await attempt()).toBe(200);

    await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { active: false } });
    expect(await attempt()).toBe(401);
    expect(await inTeam()).toBe(true); // inaktiv bleibt sichtbar und bearbeitbar

    const a = await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { archived: true } });
    expect(a.json()).toMatchObject({ archived: true, active: false });
    expect(await inTeam()).toBe(false);
    expect(await attempt()).toBe(401);
    const all = (await app.inject({ url: '/api/users', headers: chef })).json();
    expect(all.find((x: { id: string }) => x.id === u.id)).toMatchObject({ archived: true }); // Archiv-Liste bekommt sie über /users

    await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { archived: false } });
    expect(await inTeam()).toBe(true);
  });
});

describe('Arbeitstage ändern: bestehender (auch genehmigter) Urlaub wird neu gezählt', () => {
  it('Wechsel auf Di–Fr, später ab Datum Mo–Do: Urlaubstage, Resturlaub und Überstunden-Soll folgen', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'wdchg@t.de', name: 'Wd Chg', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 32, password: 'passwort-12345', vacationDays: 30 } })).json();
    const v = (await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-11-02', endDate: '2026-11-06' } })).json();
    expect(v).toMatchObject({ status: 'approved', days: 5 });
    const days = async () => ((await app.inject({ url: `/api/absences?all=true&userId=${u.id}`, headers: chef })).json() as { days: number }[])[0]!.days;
    const taken = async () => (await app.inject({ url: `/api/absences/balance?year=2026&userId=${u.id}`, headers: chef })).json().taken;
    const absDays = async () => (await app.inject({ url: `/api/reports/overtime?userId=${u.id}&through=2026-11-20`, headers: chef })).json().months.at(-1).absenceDays;

    expect(await absDays()).toBe(5);
    await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { schedules: [{ validFrom: '2026-01-05', weeklyHours: 32, workdays: '2345' }] } });
    expect([await days(), await taken(), await absDays()]).toEqual([4, 4, 4]); // Montag zählt nicht mehr
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/schedules/2026-11-01`, headers: chef, payload: { weeklyHours: 32, workdays: '1234' } });
    expect([await days(), await taken(), await absDays()]).toEqual([4, 4, 4]); // Mo–Do: Freitag zählt nicht
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/schedules/2026-11-01`, headers: chef, payload: { weeklyHours: 32, workdays: '135' } });
    expect([await days(), await taken(), await absDays()]).toEqual([3, 3, 3]); // Mo, Mi, Fr
  });
});

describe('Betrieblich halbe Tage (24.12., 31.12.)', () => {
  it('Urlaub zählt 0,5, Soll nur 50 %, bestehender Urlaub wird umgerechnet, Löschen stellt zurück', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'half@t.de', name: 'Half Day', role: 'ma', state: 'NW', employmentStart: '2025-12-01', weeklyHours: 40, password: 'passwort-12345', vacationDays: 30 } })).json();
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/2025`, headers: chef, payload: { days: 30 } });
    const target = async () => (await app.inject({ url: `/api/reports/overtime?userId=${u.id}&through=2025-12-31`, headers: chef })).json().months.at(-1).targetHours;
    const prev = async (from: string, to: string) => (await app.inject({ url: `/api/absences/preview?from=${from}&to=${to}&halfDay=false&userId=${u.id}`, headers: chef })).json();

    // Urlaub 22.–24.12. (Mo–Mi) als ganze Tage = 3
    const v = (await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2025-12-22', endDate: '2025-12-24' } })).json();
    expect(v.days).toBe(3);
    expect(await target()).toBe(21 * 8 - 3 * 8); // Dezember 2025: 21 Arbeitstage (ohne 25./26.), davon 3 Urlaub

    // 24.12. wird betrieblich halber Tag
    const created = await app.inject({ method: 'POST', url: '/api/holidays/company', headers: chef, payload: { date: '2025-12-24', name: 'Heiligabend', half: true } });
    expect(created.statusCode).toBe(201);
    const list = (await app.inject({ url: '/api/holidays?year=2025&state=NW', headers: chef })).json();
    expect(list.find((h: { date: string }) => h.date === '2025-12-24')).toMatchObject({ kind: 'company', half: true });

    const p = await prev('2025-12-22', '2025-12-24');
    expect(p.days).toBe(2.5);
    expect(p.halfDays).toEqual([{ date: '2025-12-24', name: 'Heiligabend' }]);
    expect(p.holidays).toEqual([]); // kein ganzer freier Tag
    const mine = ((await app.inject({ url: '/api/absences?all=true&userId=' + u.id, headers: chef })).json() as { days: number }[])[0]!;
    expect(mine.days).toBe(2.5); // genehmigter Urlaub wurde umgerechnet
    expect((await app.inject({ url: `/api/absences/balance?year=2025&userId=${u.id}`, headers: chef })).json().taken).toBe(2.5);
    // Soll: 24.12. nur 4 Std.; Urlaub deckt davon 4 Std. ab → 21*8 − 4 (halber Tag) − (2*8 + 4)
    expect(await target()).toBe(21 * 8 - 4 - (2 * 8 + 4));

    // ohne Urlaub: 24.12. hat nur 4 Std. Soll
    await app.inject({ method: 'POST', url: `/api/absences/${v.id}/cancel`, headers: chef });
    expect(await target()).toBe(21 * 8 - 4);

    // wieder als ganzer Arbeitstag
    const hid = list.find((h: { date: string }) => h.date === '2025-12-24').id;
    await app.inject({ method: 'DELETE', url: `/api/holidays/company/${hid}`, headers: chef });
    expect(await target()).toBe(21 * 8);
  });
});

describe('Person ohne Sollzeit (arbeitet nie, z. B. Freelancer)', () => {
  it('kein Soll, keine Plusstunden aus erfasster Zeit, kein Urlaub buchbar; Wechsel in/aus der Sollzeit möglich', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'free@t.de', name: 'Free Lancer', role: 'ma', state: null, employmentStart: '2026-10-05', weeklyHours: 0, workdays: '', vacationDays: 0, password: 'passwort-12345' } })).json();
    expect(u).toMatchObject({ workdays: '', workdaysLabel: 'keine', weeklyHours: 0 });
    // erfasste Zeit erzeugt keine Plusstunden
    await app.inject({ method: 'POST', url: '/api/time/entries', headers: chef, payload: { userId: u.id, startedAt: '2026-10-12T07:00:00Z', endedAt: '2026-10-12T11:00:00Z' } });
    const ot = (await app.inject({ url: `/api/reports/overtime?userId=${u.id}&through=2026-11-20`, headers: chef })).json();
    expect(ot.balanceHours).toBe(0);
    expect(ot.months.every((m: { targetHours: number }) => m.targetHours === 0)).toBe(true);
    // Urlaub ist nicht buchbar: keine Arbeitstage
    const v = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-11-02', endDate: '2026-11-06' } });
    expect(v.statusCode).toBe(400);
    expect(v.json().code).toBe('no_workdays');
    // /users/workdays liefert den leeren Wochentage-Satz (Kalender: alle Tage „arbeitet nicht“)
    const wd = (await app.inject({ url: '/api/users/workdays', headers: chef })).json().find((w: { userId: string }) => w.userId === u.id);
    expect(wd.schedule[0].workdays).toBe('');
    // später Anstellung ab 02.11.: normale Sollzeit
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/schedules/2026-11-02`, headers: chef, payload: { weeklyHours: 40, workdays: '12345' } });
    const ok = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-11-09', endDate: '2026-11-10' } });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().days).toBe(2);
  });
});

describe('Eigene Reihenfolge im Teamkalender', () => {
  it('wird pro Person gespeichert, ist nur für diese Person sichtbar und lässt sich zurücksetzen', async () => {
    const chef = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;
    const a = (await app.inject({ url: '/api/users', headers: chef })).json() as { id: string }[];
    const ids = a.map((u) => u.id).reverse();
    expect((await app.inject({ url: '/api/auth/team-order', headers: chef })).json()).toEqual({ ids: [], hidden: [] }); // Standard: alphabetisch
    expect((await app.inject({ method: 'PUT', url: '/api/auth/team-order', headers: chef, payload: { ids } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/team-order', headers: chef })).json()).toEqual({ ids, hidden: [] });
    expect((await app.inject({ url: '/api/auth/team-order', headers: emp })).json()).toEqual({ ids: [], hidden: [] }); // andere sehen ihre eigene Reihenfolge
    expect((await app.inject({ method: 'PUT', url: '/api/auth/team-order', headers: chef, payload: { ids: ['kein-uuid'] } })).statusCode).toBe(400);
    // Kollegen ausblenden (pro Person) – die Reihenfolge bleibt dabei erhalten
    const hide = [ids[0]!];
    expect((await app.inject({ method: 'PUT', url: '/api/auth/team-order', headers: chef, payload: { ids, hidden: hide } })).json()).toEqual({ ids, hidden: hide });
    expect((await app.inject({ url: '/api/auth/team-order', headers: emp })).json().hidden).toEqual([]); // nur für die eigene Ansicht
    expect((await app.inject({ method: 'PUT', url: '/api/auth/team-order', headers: chef, payload: { ids: [], hidden: [] } })).json()).toEqual({ ids: [], hidden: [] });
    expect((await app.inject({ url: '/api/auth/team-order' })).statusCode).toBe(401);
  });
});

describe('Vertragsende (Kündigung/Austritt)', () => {
  it('Überstunden enden mit dem Vertrag, Urlaub im Austrittsjahr anteilig, danach keiner; Abwesenheiten nach dem Ende gesperrt; Datum nur für Leitung sichtbar', async () => {
    const chef = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'exit@t.de', name: 'Exit Person', role: 'ma', state: 'NW', employmentStart: '2025-01-06', weeklyHours: 40, password: 'passwort-12345', vacationDays: 30 } })).json();
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/2025`, headers: chef, payload: { days: 30 } });
    const ot = async (through: string) => (await app.inject({ url: `/api/reports/overtime?userId=${u.id}&through=${through}`, headers: chef })).json();
    const full = await ot('2025-12-31');
    expect(full.months.at(-1).month).toBe('2025-12');

    // Vertragsende 30.06.2025 (Monatsletzter) → 6 volle Monate = 15 von 30 Tagen
    const r = await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { employmentEnd: '2025-06-30' } });
    expect(r.json().employmentEnd).toBe('2025-06-30');
    const after = await ot('2025-12-31');
    expect(after.months.at(-1).month).toBe('2025-06'); // keine Monate nach dem Vertragsende
    expect((await app.inject({ url: `/api/absences/balance?year=2025&userId=${u.id}`, headers: chef })).json()).toMatchObject({ entitlement: 15, proratedFrom: 30 });
    expect((await app.inject({ url: `/api/absences/balance?year=2026&userId=${u.id}`, headers: chef })).json()).toMatchObject({ entitlement: 0, remaining: 0 }); // später kein Anspruch

    const list = (await app.inject({ url: `/api/users/${u.id}/entitlements`, headers: chef })).json() as { year: number; days: number; proratedDays?: number }[];
    expect(list.find((e) => e.year === 2025)).toMatchObject({ days: 30, proratedDays: 15 }); // Jahresanspruch bleibt, anteilig zusätzlich

    // Ende mitten im Monat (15.03.): nur 2 volle Monate = 5 Tage
    await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { employmentEnd: '2025-03-15' } });
    expect((await app.inject({ url: `/api/absences/balance?year=2025&userId=${u.id}`, headers: chef })).json()).toMatchObject({ entitlement: 5 });

    // Abwesenheit nach dem Ende: abgelehnt; vor dem Ende: möglich
    const bad = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2025-03-12', endDate: '2025-03-18' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('after_contract_end');
    expect((await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2025-03-10', endDate: '2025-03-11' } })).statusCode).toBe(201);

    // Plausibilität und Sichtbarkeit
    expect((await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { employmentEnd: '2024-12-31' } })).statusCode).toBe(400);
    const asEmp = ((await app.inject({ url: '/api/users', headers: emp })).json() as { id: string; employmentEnd?: string }[]).find((x) => x.id === u.id)!;
    expect(asEmp.employmentEnd).toBeUndefined(); // Kolleginnen und Kollegen sehen das Vertragsende nicht
    const ov = ((await app.inject({ url: '/api/overview/team', headers: chef })).json().users as { id: string; employmentEnd: string | null }[]).find((x) => x.id === u.id)!;
    expect(ov.employmentEnd).toBe('2025-03-15');

    // Vertragsende wieder entfernen = unbefristet
    await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { employmentEnd: null } });
    expect((await ot('2025-12-31')).months.at(-1).month).toBe('2025-12');
  });
});

describe('Urlaubs-Wochentage getrennt von den Arbeitstagen', () => {
  it('arbeitet nur Di/Do, Urlaub auf 5-Tage-Woche: jeder Urlaubstag zählt 1 und mindert das Soll um Wochenzeit ÷ 5', async () => {
    const chef = (await login('admin@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'walter2@t.de', name: 'Walter Zwei', role: 'ma', state: 'NW', employmentStart: '2026-11-02', weeklyHours: 16, workdays: '24', vacationWeekdays: '12345', password: 'passwort-12345', vacationDays: 30 } })).json();
    expect(u).toMatchObject({ workdays: '24', vacationWeekdays: '12345', weeklyHours: 16 });
    await app.inject({ method: 'PUT', url: `/api/users/${u.id}/entitlements/2026`, headers: chef, payload: { days: 30 } });
    const target = async () => (await app.inject({ url: `/api/reports/overtime?userId=${u.id}&through=2026-11-13`, headers: chef })).json().months.at(-1).targetHours;
    expect(await target()).toBe(32); // Di + Do an 2 Wochen = 4 Tage × 8 Std.

    // Urlaub auf einem Montag (kein Arbeitstag): zählt 1 Tag, Soll sinkt um 16 ÷ 5 = 3,2 Std.
    const mon = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-11-09', endDate: '2026-11-09' } });
    expect(mon.json().days).toBe(1);
    expect(await target()).toBe(28.8);

    // Urlaub auf einem Dienstag (Arbeitstag): ebenfalls 1 Tag und −3,2 Std.
    const tue = await app.inject({ method: 'POST', url: '/api/absences', headers: chef, payload: { userId: u.id, type: 'vacation', startDate: '2026-11-10', endDate: '2026-11-10' } });
    expect(tue.json().days).toBe(1);
    expect(await target()).toBe(25.6);

    // Vorschau: ganze Woche Mo–Fr = 5 Urlaubstage; Krank dagegen nur auf den Arbeitstagen (2)
    const prev = async (type: string) => (await app.inject({ url: `/api/absences/preview?from=2026-11-16&to=2026-11-20&halfDay=false&userId=${u.id}&type=${type}`, headers: chef })).json();
    expect((await prev('vacation')).days).toBe(5);
    expect((await prev('sick')).days).toBe(2);
    expect((await app.inject({ url: `/api/absences/balance?year=2026&userId=${u.id}`, headers: chef })).json().taken).toBe(2);

    // Ohne eigene Urlaubs-Wochentage zählt Urlaub wie bisher auf den Arbeitstagen
    await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { schedules: [{ validFrom: '2026-11-02', weeklyHours: 16, workdays: '24', vacationWeekdays: null }] } });
    expect((await prev('vacation')).days).toBe(2);
  });
});

describe('Zeiten-Sync (z. B. Clockodo über n8n)', () => {
  it('legt an, aktualisiert, ändert nichts bei Wiederholung, löscht fehlende im Fenster; meldet unbekannte Personen; sichert leere Listen und gesperrte Tage', async () => {
    const chef = (await login('admin@t.de')).headers;
    const emp = (await login('emp@t.de')).headers;
    const u = (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'sync@t.de', name: 'Sync Person', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } })).json();
    const sync = (payload: object, headers = chef) => app.inject({ method: 'POST', url: '/api/time/sync', headers, payload });
    const window = { source: 'clockodo', from: '2026-11-09T00:00:00Z', to: '2026-11-20T00:00:00Z' };
    const e = (id: string, day: string, from = '07:00', to = '11:00', description = 'Arbeit') => ({ externalId: id, email: 'sync@t.de', startedAt: `2026-11-${day}T${from}:00Z`, endedAt: `2026-11-${day}T${to}:00Z`, description });
    const mine = async () => ((await app.inject({ url: `/api/time/entries?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z&userId=${u.id}`, headers: chef })).json() as { externalId: string; description: string; endedAt: string }[]);

    expect((await sync({ ...window, entries: [e('1', '10')] }, emp)).statusCode).toBe(403); // nur Chef
    // Datenbank-Regel: überlappende Zeiten derselben Person sind auch über den Abgleich unmöglich (409), Anschließen geht
    const clash = await sync({ ...window, entries: [e('ov1', '12', '07:00', '10:00'), e('ov2', '12', '09:00', '11:00')] });
    expect(clash.statusCode).toBe(409); expect(clash.json().code).toBe('time_overlap');
    expect((await mine()).some((x) => x.externalId === 'ov1')).toBe(false); // nichts halb gespeichert

    const first = (await sync({ ...window, entries: [e('1', '10'), e('2', '11', '07:00', '15:00')] })).json();
    expect(first).toMatchObject({ created: 2, updated: 0, unchanged: 0, deleted: 0 });
    expect((await mine()).map((x) => x.externalId).sort()).toEqual(['clockodo:1', 'clockodo:2']);

    // Wiederholung: nichts doppelt
    expect((await sync({ ...window, entries: [e('1', '10'), e('2', '11', '07:00', '15:00')] })).json()).toMatchObject({ created: 0, updated: 0, unchanged: 2, deleted: 0 });

    // In Clockodo geändert (Ende, Text) und einen Eintrag gelöscht, einen neuen unbekannter Person dazu
    const third = (await sync({ ...window, entries: [e('1', '10', '07:00', '12:00', 'Neu'), { ...e('9', '12'), email: 'niemand@t.de' }] })).json();
    expect(third).toMatchObject({ created: 0, updated: 1, deleted: 1, unknownUsers: ['niemand@t.de'] });
    const after = await mine();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ externalId: 'clockodo:1', description: 'Neu' });

    // Manuell erfasste Einträge (ohne externalId) bleiben unangetastet
    await app.inject({ method: 'POST', url: '/api/time/entries', headers: chef, payload: { userId: u.id, startedAt: '2026-11-13T07:00:00Z', endedAt: '2026-11-13T09:00:00Z' } });
    await sync({ ...window, entries: [e('1', '10', '07:00', '12:00', 'Neu')] });
    expect((await mine()).filter((x) => !x.externalId)).toHaveLength(1);

    // Sicherung: leere Liste löscht nur mit Bestätigung
    const empty = await sync({ ...window, entries: [] });
    expect(empty.statusCode).toBe(409);
    expect(empty.json().code).toBe('empty_sync');
    expect((await sync({ ...window, entries: [], confirmEmpty: true })).json()).toMatchObject({ deleted: 1 });

    // Gesperrte Tage werden nicht angefasst
    await sync({ ...window, entries: [e('3', '16')] });
    await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { lockedUntil: '2026-11-17', chefBypassLock: false } });
    const locked = (await sync({ ...window, entries: [e('3', '16', '07:00', '10:00'), e('4', '16', '12:00', '14:00')] })).json();
    expect(locked.skipped.map((s: { reason: string }) => s.reason).sort()).toEqual(['locked', 'locked']);
    expect(locked).toMatchObject({ created: 0, updated: 0 });
    await app.inject({ method: 'PUT', url: '/api/settings', headers: chef, payload: { lockedUntil: null } });

    // Ungültige Zeiten / außerhalb des Fensters
    const bad = (await sync({ ...window, entries: [e('5', '12', '12:00', '08:00'), e('6', '25')] })).json();
    expect(bad.skipped.map((s: { reason: string }) => s.reason).sort()).toEqual(['invalid_times', 'outside_window']);
  });
});

describe('Rechte und Aufgaben-Boards', () => {
  const as = (email: string) => login(email).then((r) => r.headers);
  const mk = async (chef: Record<string, string>, email: string) => (await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email, name: email.split('@')[0], role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } })).json() as { id: string };

  it('Rechnungen: StBVV-Gebühren, Kunden, Leistungen, Nummernkreis, Entwurf → abgeschlossen, PDF, Rechte', async () => {
    const chef = await as('admin@t.de');
    const ma = await as('emp@t.de');
    expect((await app.inject({ url: '/api/invoicing/invoices', headers: ma })).statusCode).toBe(403); // ohne Recht
    // Gebührenrechner (Tabelle A: 50.000 € → 1.304 €; 3/10 davon = 391,20 €; oberhalb der Tabelle mit Zuschlägen)
    const fee = (await app.inject({ url: '/api/invoicing/stbvv/fee?table=A&value=50000&tenth=3', headers: chef })).json();
    expect(fee.fullFeeCents).toBe(130400); expect(fee.feeCents).toBe(39120);
    expect((await app.inject({ url: '/api/invoicing/stbvv/fee?table=A&value=700000&tenth=10', headers: chef })).json().fullFeeCents).toBe(340400 + 2 * 14900);
    expect((await app.inject({ url: '/api/invoicing/stbvv/fee?table=C&value=520000&tenth=10', headers: chef })).json().fullFeeCents).toBe(51200 + 3600);
    // Rechte: Recht „invoices“ für den Mitarbeiter
    await app.inject({ method: 'PUT', url: `/api/users/${(await app.inject({ url: '/api/auth/me', headers: ma })).json().id}/permissions`, headers: chef, payload: { permissions: ['invoices'] } });
    expect((await app.inject({ url: '/api/invoicing/invoices', headers: ma })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/invoicing/settings', headers: ma, payload: {} })).statusCode).toBe(403); // Einstellungen nur Chef
    // Einstellungen, Kunde, Standardkatalog
    // ohne vollständige Einstellungen keine neue Rechnung
    expect((await app.inject({ url: '/api/invoicing/readiness', headers: ma })).json()).toMatchObject({ ready: false });
    const early = await app.inject({ method: 'POST', url: '/api/invoicing/invoices', headers: ma, payload: {} });
    expect(early.statusCode).toBe(400); expect(early.json().error).toContain('Einstellungen');
    const st = await app.inject({ method: 'PUT', url: '/api/invoicing/settings', headers: chef, payload: { company: { name: 'Steuer-Pause GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna Beispiel', email: 'rechnung@steuer-pause.de', phone: '030 123456' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' } } });
    expect(st.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/invoicing/readiness', headers: ma })).json()).toEqual({ ready: true, missing: [] });
    const cust = (await app.inject({ method: 'POST', url: '/api/invoicing/customers', headers: ma, payload: { name: 'Müller GmbH', street: 'Hauptstr. 5', zip: '50667', city: 'Köln', email: 'einkauf@mueller.example' } })).json();
    expect(cust.number).toMatch(/^K-/);
    expect((await app.inject({ method: 'POST', url: '/api/invoicing/services', headers: ma, payload: { name: 'X', kind: 'fixed' } })).statusCode).toBe(403); // Katalog pflegen nur Chefs
    expect((await app.inject({ method: 'POST', url: '/api/invoicing/services/import-standard', headers: ma, payload: {} })).statusCode).toBe(403);
    const std = (await app.inject({ url: '/api/invoicing/standard-services', headers: chef })).json();
    expect(std.length).toBeGreaterThan(60);
    const { setLawFetcher: setLaw } = await import('../src/lib/stbvvUpdate.js');
    const { readFileSync: rf } = await import('node:fs');
    setLaw(async () => rf(new URL('./fixtures/stbgebv.xml', import.meta.url), 'utf8'));
    const imp = (await app.inject({ method: 'POST', url: '/api/invoicing/services/import-standard', headers: chef, payload: { keys: ['24-1', '33-1', '27-1'] } })).json();
    expect(imp).toMatchObject({ imported: 3, fromXml: 3, stbvv: 3, xmlReachable: true });
    const svc27 = (await app.inject({ url: '/api/invoicing/services', headers: chef })).json().find((x: { standardKey?: string }) => x.standardKey === '27-1');
    expect(svc27).toMatchObject({ tenthFrom: 0.5, tenthTo: 6, rateBase: 20 }); // 1/20 bis 12/20 aus dem XML
    // XML nicht erreichbar → eingebaute Werte
    setLaw(async () => { throw new Error('offline'); });
    const imp2 = (await app.inject({ method: 'POST', url: '/api/invoicing/services/import-standard', headers: chef, payload: { keys: ['25-1'] } })).json();
    expect(imp2).toMatchObject({ imported: 1, fromXml: 0, xmlReachable: false });
    setLaw(null);
    expect((await app.inject({ method: 'POST', url: '/api/invoicing/services/import-standard', headers: chef, payload: { keys: ['24-1'] } })).json().imported).toBe(0); // nicht doppelt
    // Rechnung als Entwurf: StBVV-Position wird serverseitig berechnet
    const draft = (await app.inject({ method: 'POST', url: '/api/invoicing/invoices', headers: ma, payload: {
      customerId: cust.id, issueDate: '2026-12-15',
      items: [{ title: 'Einkommensteuererklärung 2025', stbvv: { table: 'A', value: 50000, tenth: 3, paragraph: '§ 24 Abs. 1 Nr. 1 StBVV', valueLabel: 'Summe der positiven Einkünfte' }, taxRate: 19 }, { title: 'Beratung', quantity: 2, unit: 'Std.', unitPriceCents: 15000, discountPct: 10, taxRate: 19 }],
    } })).json();
    expect(draft.status).toBe('draft'); expect(draft.number).toBeNull();
    expect(draft.items[0].unitPriceCents).toBe(39120);
    expect(draft.netCents).toBe(39120 + 27000); expect(draft.taxCents).toBe(Math.round((39120 + 27000) * 0.19)); expect(draft.grossCents).toBe(draft.netCents + draft.taxCents);
    expect((await app.inject({ url: `/api/invoicing/invoices/${draft.id}/pdf`, headers: ma })).headers['content-type']).toBe('application/pdf'); // Entwurfs-PDF
    // Vorlagen: nur Chefs pflegen, jeder mit Rechnungsrecht nutzt sie
    const tplBody = { name: 'BWA-Paket', title: 'Rechnung BWA', items: [{ title: 'Betriebswirtschaftliche Auswertung', quantity: 1, unit: 'Stk.', unitPriceCents: 4500, taxRate: 19 }, { title: 'Auslagenpauschale', quantity: 1, unitPriceCents: 500, taxRate: 19 }] };
    expect((await app.inject({ method: 'POST', url: '/api/invoicing/templates', headers: ma, payload: tplBody })).statusCode).toBe(403);
    const tpl = (await app.inject({ method: 'POST', url: '/api/invoicing/templates', headers: chef, payload: tplBody })).json();
    expect((await app.inject({ url: '/api/invoicing/templates', headers: ma })).json()).toHaveLength(1);
    const fromTpl = (await app.inject({ method: 'POST', url: '/api/invoicing/invoices', headers: ma, payload: { templateId: tpl.id, customerId: cust.id } })).json();
    expect(fromTpl).toMatchObject({ status: 'draft', title: 'Rechnung BWA', netCents: 5000 });
    expect(fromTpl.items).toHaveLength(2);
    const saved = (await app.inject({ method: 'POST', url: `/api/invoicing/templates/from-invoice/${draft.id}`, headers: chef, payload: { name: 'ESt-Standard' } })).json();
    expect(saved.items).toHaveLength(2);
    expect((await app.inject({ method: 'DELETE', url: `/api/invoicing/templates/${saved.id}`, headers: chef })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/invoicing/invoices', headers: ma, payload: { templateId: '00000000-0000-4000-8000-000000000000' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: '/api/invoicing/services', headers: ma })).statusCode).toBe(403);
    // Freigabe-Ablauf: Mitarbeiter dürfen nicht selbst abschließen, sondern geben ab; Freigeber geben mit Kommentar zurück oder frei
    const inv = (path: string, headers: { cookie: string }, payload: unknown = {}) => app.inject({ method: 'POST', url: `/api/invoicing/invoices/${draft.id}/${path}`, headers, payload: payload as object });
    expect((await inv('finalize', ma)).statusCode).toBe(403);
    expect((await inv('submit', ma)).json().status).toBe('review');
    expect((await app.inject({ method: 'PUT', url: `/api/invoicing/invoices/${draft.id}`, headers: ma, payload: { issueDate: '2026-12-15', items: [] } })).statusCode).toBe(403); // liegt zur Freigabe vor
    expect((await inv('return', ma, { comment: 'x' })).statusCode).toBe(403);
    expect((await inv('return', chef, { comment: '  ' })).statusCode).toBe(400); // Kommentar ist Pflicht
    const back = (await inv('return', chef, { comment: 'Bitte Leistungszeitraum ergänzen.' })).json();
    expect(back).toMatchObject({ status: 'draft', returned: true });
    expect(back.events.map((e: { kind: string }) => e.kind)).toEqual(['created', 'submitted', 'returned']);
    expect(back.events.at(-1).note).toBe('Bitte Leistungszeitraum ergänzen.');
    expect((await inv('comments', ma, { text: 'Erledigt, bitte prüfen.' })).json().events.at(-1)).toMatchObject({ kind: 'comment', userName: expect.any(String) });
    expect((await inv('submit', ma)).json().status).toBe('review');
    expect((await inv('withdraw', ma)).json().status).toBe('draft'); // Zurückziehen
    expect((await inv('submit', ma)).json().status).toBe('review');
    // Abschließen (= Freigeben): Nummer lückenlos, danach unveränderlich
    const fin = (await inv('finalize', chef)).json();
    expect(fin.status).toBe('open'); expect(fin.number).toBe('RE-2026-0001');
    expect((await app.inject({ method: 'PUT', url: `/api/invoicing/invoices/${draft.id}`, headers: ma, payload: { issueDate: '2026-12-15', items: [] } })).statusCode).toBe(409);
    const d2 = (await app.inject({ method: 'POST', url: '/api/invoicing/invoices', headers: ma, payload: { customerId: cust.id, issueDate: '2026-12-16', items: [{ title: 'X', unitPriceCents: 1000, taxRate: 7 }] } })).json();
    expect((await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${d2.id}/finalize`, headers: chef })).json().number).toBe('RE-2026-0002');
    const pdf = await app.inject({ url: `/api/invoicing/invoices/${draft.id}/pdf`, headers: ma });
    expect(pdf.statusCode).toBe(200); expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    // Mahnungen: 1. und 2. Mahnung, danach Schluss
    const rem = (payload: object, h = chef) => app.inject({ method: 'POST', url: `/api/invoicing/invoices/${draft.id}/reminders`, headers: h, payload });
    expect((await rem({}, ma)).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${draft.id}/reminders`, headers: chef, payload: { issueDate: '2026-12-20', dueDate: '2026-12-19' } })).statusCode).toBe(422);
    const r1 = await rem({ feeCents: 500, note: 'Bitte um Zahlung.' });
    expect(r1.statusCode).toBe(201); expect(r1.json()).toMatchObject({ level: 1, feeCents: 500 });
    expect((await app.inject({ url: `/api/invoicing/invoices/${draft.id}/reminders`, headers: chef })).json().next).toMatchObject({ level: 2 });
    const r2 = await rem({ interestCents: 120 });
    expect(r2.json().level).toBe(2);
    expect((await rem({})).statusCode).toBe(409); // maximal zwei Mahnungen
    expect((await app.inject({ url: `/api/invoicing/invoices/${draft.id}/reminders`, headers: chef })).json().next).toBeNull();
    for (const l of [1, 2]) { const pr = await app.inject({ url: `/api/invoicing/invoices/${draft.id}/reminders/${l}/pdf`, headers: chef }); expect(pr.statusCode).toBe(200); expect(pr.rawPayload.subarray(0, 5).toString()).toBe('%PDF-'); }
    const shown = (await app.inject({ url: `/api/invoicing/invoices/${draft.id}`, headers: chef })).json();
    expect(shown.reminders).toHaveLength(2); expect(shown.can.remind).toBe(true);
    expect(shown.events.map((e: { kind: string }) => e.kind)).toContain('reminder');
    // Dokumentenablage: nur Chef, nach Mandant, festgeschrieben, nicht löschbar
    expect((await app.inject({ url: '/api/dms/documents', headers: ma })).statusCode).toBe(403);
    const dms = (await app.inject({ url: '/api/dms/documents', headers: chef })).json().documents;
    expect(dms.filter((x: { kind: string }) => x.kind === 'reminder')).toHaveLength(2);
    expect(dms.find((x: { kind: string; invoiceNumber: string }) => x.kind === 'invoice' && x.invoiceNumber === 'RE-2026-0001')).toMatchObject({ customerName: 'Müller GmbH', year: '2026' });
    const dl = await app.inject({ url: `/api/dms/documents/reminder/${r1.json().id}/download`, headers: chef });
    expect(dl.statusCode).toBe(200); expect(dl.headers['content-disposition']).toContain('attachment'); expect(dl.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await app.inject({ url: `/api/dms/documents/invoice/${draft.id}/download`, headers: chef })).statusCode).toBe(200);
    expect((await app.inject({ url: `/api/dms/documents/reminder/${r1.json().id}/download?inline=1`, headers: chef })).headers['content-disposition']).toContain('inline');
    expect(dms.every((x: { sha256: string }) => /^[0-9a-f]{64}$/.test(x.sha256))).toBe(true);
    // einmal erzeugt = nie neu erzeugt: zweiter Abruf byte-identisch (Rechnung, Mahnung)
    const again = await app.inject({ url: `/api/dms/documents/reminder/${r1.json().id}/download`, headers: chef });
    expect(again.rawPayload.equals(dl.rawPayload)).toBe(true);
    const p1 = await app.inject({ url: `/api/invoicing/invoices/${draft.id}/pdf`, headers: chef }); const p2 = await app.inject({ url: `/api/invoicing/invoices/${draft.id}/pdf`, headers: ma });
    expect(p1.rawPayload.equals(p2.rawPayload)).toBe(true);
    const rp1 = await app.inject({ url: `/api/invoicing/invoices/${draft.id}/reminders/1/pdf`, headers: chef }); const rp2 = await app.inject({ url: `/api/invoicing/invoices/${draft.id}/reminders/1/pdf`, headers: chef });
    expect(rp1.rawPayload.equals(rp2.rawPayload)).toBe(true); expect(rp1.rawPayload.equals(dl.rawPayload)).toBe(true);
    expect((await app.inject({ url: '/api/dms/verify', headers: chef })).json()).toMatchObject({ ok: true });
    for (const m of ['DELETE', 'PUT', 'PATCH', 'POST'] as const) expect([404, 405]).toContain((await app.inject({ method: m, url: `/api/dms/documents/reminder/${r1.json().id}`, headers: chef })).statusCode);
    // bezahlt, Zusammenfassung, ohne Kunde nicht abschließbar, Entwurf löschen
    expect((await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${draft.id}/paid`, headers: chef, payload: { paid: true } })).json().status).toBe('paid');
    expect((await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${draft.id}/paid`, headers: ma, payload: { paid: false } })).statusCode).toBe(403); // Zahlungen nur mit „versenden“
    // Zahlungsdatum: Zukunft und Zeitpunkt vor dem Rechnungsdatum sind unzulässig, ein gültiges Datum wird gespeichert und gefiltert
    const paidOn = (payload: object) => app.inject({ method: 'POST', url: `/api/invoicing/invoices/${draft.id}/paid`, headers: chef, payload });
    expect((await paidOn({ paid: true, paidAt: '2999-01-01' })).statusCode).toBe(422);
    expect((await paidOn({ paid: true, paidAt: '2000-01-01' })).statusCode).toBe(422);
    const okDay = new Date().toISOString().slice(0, 10);
    expect((await paidOn({ paid: true, paidAt: okDay })).json().paidAt).toBe(okDay);
    const byPay = async (qs: string) => (await app.inject({ url: `/api/invoicing/invoices?${qs}`, headers: chef })).json() as { id: string }[];
    expect((await byPay('payment=paid')).some((r) => r.id === draft.id)).toBe(true);
    expect((await byPay('payment=open')).some((r) => r.id === draft.id)).toBe(false);
    expect((await byPay('status=approved')).some((r) => r.id === draft.id)).toBe(true); // freigegeben, noch nicht versendet
    expect((await byPay('status=sent')).some((r) => r.id === draft.id)).toBe(false);
    const sum = (await app.inject({ url: '/api/invoicing/summary', headers: ma })).json();
    expect(sum.openCount).toBe(1);
    const d3 = (await app.inject({ method: 'POST', url: '/api/invoicing/invoices', headers: ma, payload: {} })).json();
    expect((await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${d3.id}/finalize`, headers: chef })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: `/api/invoicing/invoices/${d3.id}`, headers: ma })).statusCode).toBe(200);
    // Vorschau mit Design (Chef)
    const prev = await app.inject({ method: 'POST', url: '/api/invoicing/preview-pdf', headers: chef, payload: { design: { accent: '#0055aa', font: 'Times-Roman', tableStyle: 'zebra' } } });
    expect(prev.statusCode).toBe(200); expect(prev.headers['content-type']).toBe('application/pdf');
  });

  it('Rechnungen: Rechte getrennt (erstellen/freigeben/versenden), Vier-Augen-Prinzip, Versand', async () => {
    const chef = await as('admin@t.de');
    const mk = async (email: string, name: string, permissions: string[]) => {
      const made = await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email, name, role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: 'passwort-12345' } });
      expect(made.statusCode).toBe(201);
      await app.inject({ method: 'PUT', url: `/api/users/${made.json().id}/permissions`, headers: chef, payload: { permissions } });
      return as(email);
    };
    const maker = await mk('rg-maker@t.de', 'Mia Maker', ['invoices']);
    const approver = await mk('rg-approver@t.de', 'Ali Approver', ['invoices_approve']); // „freigeben“ schließt „erstellen“ ein
    const sender = await mk('rg-sender@t.de', 'Sam Sender', ['invoices_send']);
    expect((await app.inject({ url: '/api/auth/me', headers: approver })).json().permissions).toEqual(['invoices_approve', 'invoices']);
    // Vier-Augen-Prinzip einschalten (Einstellungen vollständig laden, ändern, speichern)
    const cur = (await app.inject({ url: '/api/invoicing/settings', headers: chef })).json();
    Object.assign(cur.company, { name: 'Steuer-Pause GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna Beispiel', email: 'rechnung@steuer-pause.de', phone: '030 123456' });
    Object.assign(cur.bank, { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' });
    cur.workflow.fourEyes = true;
    expect((await app.inject({ method: 'PUT', url: '/api/invoicing/settings', headers: chef, payload: cur })).statusCode).toBe(200);
    const cust = (await app.inject({ method: 'POST', url: '/api/invoicing/customers', headers: maker, payload: { name: 'Freigabe KG', street: 'Weg 2', zip: '50667', city: 'Köln', email: 'k@freigabe.example' } })).json();
    const mkInv = async (who: { cookie: string }) => (await app.inject({ method: 'POST', url: '/api/invoicing/invoices', headers: who, payload: { customerId: cust.id, items: [{ title: 'Beratung', unitPriceCents: 10000, taxRate: 19 }] } })).json();
    const act = (id: string, path: string, who: { cookie: string }, payload: object = {}) => app.inject({ method: 'POST', url: `/api/invoicing/invoices/${id}/${path}`, headers: who, payload });
    // fremde Entwürfe bearbeitet nur, wer freigeben darf
    const a = await mkInv(maker);
    expect(a.can).toMatchObject({ edit: true, submit: true, approve: false });
    expect((await app.inject({ method: 'PUT', url: `/api/invoicing/invoices/${a.id}`, headers: sender, payload: { issueDate: '2026-12-20', items: [] } })).statusCode).toBe(403);
    expect((await act(a.id, 'submit', sender)).statusCode).toBe(403);
    expect((await act(a.id, 'submit', maker)).json().status).toBe('review');
    expect((await act(a.id, 'finalize', sender)).statusCode).toBe(403); // nur „versenden“ reicht nicht zum Freigeben
    const ok = await act(a.id, 'finalize', approver);
    expect(ok.json()).toMatchObject({ status: 'open', can: { send: false, approve: false } }); // Freigeber ohne „versenden“ darf nicht senden
    expect((await act(a.id, 'send', approver, { to: 'k@freigabe.example', subject: 's', body: 'b' })).statusCode).toBe(403);
    // Versand: ohne eingerichtete Office-365-Zugangsdaten verständliche Meldung, manuell markieren geht
    const draftMail = (await app.inject({ url: `/api/invoicing/invoices/${a.id}/mail-draft`, headers: sender })).json();
    expect(draftMail).toMatchObject({ to: 'k@freigabe.example', mailReady: false }); expect(draftMail.subject).toContain('RE-');
    const noMail = await act(a.id, 'send', sender, { to: 'k@freigabe.example', subject: draftMail.subject, body: draftMail.body });
    expect(noMail.statusCode).toBe(400); expect(noMail.json().error).toContain('nicht eingerichtet');
    const sent = (await act(a.id, 'mark-sent', sender, { note: 'per Post' })).json();
    expect(sent.sentAt).toBeTruthy(); expect(sent.events.at(-1).kind).toBe('marked_sent');
    expect((await act(a.id, 'cancel', sender)).statusCode).toBe(403); // Stornieren nur mit „freigeben“
    // Vier-Augen: Freigeber kann die eigene Rechnung nicht selbst freigeben, aber abgeben; eine andere Person gibt frei
    const b = await mkInv(approver);
    expect(b.can).toMatchObject({ approve: false, approveBlockedByFourEyes: true });
    expect((await act(b.id, 'finalize', approver)).statusCode).toBe(403);
    expect((await act(b.id, 'submit', approver)).json().status).toBe('review');
    expect((await act(b.id, 'finalize', approver)).statusCode).toBe(403);
    expect((await act(b.id, 'finalize', chef)).json().status).toBe('open');
    // Liste kennt „Zur Freigabe“
    const c = await mkInv(maker); await act(c.id, 'submit', maker);
    const list = (await app.inject({ url: '/api/invoicing/invoices?status=review', headers: maker })).json();
    expect(list.map((r: { id: string }) => r.id)).toContain(c.id);
    expect(list.find((r: { id: string }) => r.id === c.id)).toMatchObject({ createdByName: 'Mia Maker' });
    expect((await app.inject({ url: '/api/invoicing/summary', headers: maker })).json().reviewCount).toBeGreaterThanOrEqual(1);
    cur.workflow.fourEyes = false;
    await app.inject({ method: 'PUT', url: '/api/invoicing/settings', headers: chef, payload: cur });
  });

  it('Ohne Zeitbindung (Provision): Merkmal an Benutzer, Übersicht, Überstunden und /auth/me; umschaltbar', async () => {
    const chef = await as('admin@t.de');
    const made = await app.inject({ method: 'POST', url: '/api/users', headers: chef, payload: { email: 'prov@t.de', name: 'Pia Provision', role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 0, timeBinding: false, password: 'passwort-12345' } });
    expect(made.statusCode).toBe(201);
    const u = made.json();
    expect(u.timeBinding).toBe(false);
    expect((await app.inject({ url: '/api/overview/team', headers: chef })).json().users.find((x: { id: string }) => x.id === u.id).timeBinding).toBe(false);
    expect((await app.inject({ url: `/api/reports/overtime?userId=${u.id}`, headers: chef })).json().timeBinding).toBe(false);
    const pia = await as('prov@t.de');
    expect((await app.inject({ url: '/api/auth/me', headers: pia })).json().timeBinding).toBe(false);
    // Standard ist „mit Zeitbindung“, umschaltbar
    expect((await app.inject({ url: '/api/auth/me', headers: chef })).json().timeBinding).toBe(true);
    const back = await app.inject({ method: 'PATCH', url: `/api/users/${u.id}`, headers: chef, payload: { timeBinding: true } });
    expect(back.json().timeBinding).toBe(true);
  });

  it('API-Schlüssel: Chefs legen an und sehen alle, Schlüssel handelt als Ersteller, Verwaltung nur mit Anmeldung', async () => {
    const chef = await as('admin@t.de');
    const chef2 = await as('chef@t.de');
    const ma = await as('emp@t.de');
    expect((await app.inject({ url: '/api/api-keys', headers: ma })).statusCode).toBe(403);
    const made = await app.inject({ method: 'POST', url: '/api/api-keys', headers: chef, payload: { name: 'n8n Import' } });
    expect(made.statusCode).toBe(201);
    const { key, id } = made.json();
    expect(key).toMatch(/^spk_/);
    // zweiter Chef sieht den Schlüssel (ohne den Klartext), Liste enthält nie den Schlüssel selbst
    const list = (await app.inject({ url: '/api/api-keys', headers: chef2 })).json();
    expect(list.find((k: { id: string }) => k.id === id)).toMatchObject({ name: 'n8n Import', createdByName: 'Admin' });
    expect(JSON.stringify(list)).not.toContain(key);
    // Schlüssel als Bearer: handelt als Chef, setzt lastUsedAt, darf aber keine Schlüssel verwalten
    const bearer = { authorization: `Bearer ${key}` };
    expect((await app.inject({ url: '/api/auth/me', headers: bearer })).json().role).toBe('chef');
    expect((await app.inject({ url: '/api/users', headers: bearer })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/api-keys', headers: bearer })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/api-keys', headers: chef })).json().find((k: { id: string; lastUsedAt: string | null }) => k.id === id).lastUsedAt).not.toBeNull();
    // falscher Schlüssel, widerrufen durch den anderen Chef
    expect((await app.inject({ url: '/api/auth/me', headers: { authorization: 'Bearer spk_falsch' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: `/api/api-keys/${id}`, headers: chef2 })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', headers: bearer })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/api-keys', headers: chef, payload: { name: ' ' } })).statusCode).toBe(400);
  });

  it('App-Anbindung: Server-Erkennung ohne Anmeldung, Rechte im Token-Login', async () => {
    const info = await app.inject({ url: '/api/app-info' });
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ app: 'steuer-pause', apiVersion: 1 });
    expect(typeof info.json().companyName).toBe('string');
    const res = await app.inject({ method: 'POST', url: '/api/auth/token', payload: { email: 'admin@t.de', password: 'passwort-12345', deviceName: 'iPhone' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.permissions).toEqual(['boards', 'invoices', 'invoices_approve', 'invoices_send']);
    expect(res.json().user.role).toBe('chef');
  });

  it('Rechteverwaltung: nur Teamleitung; ohne Recht kein Zugriff, mit Recht schon; Teamleitung hat alles', async () => {
    const chef = await as('admin@t.de');
    const ana = await mk(chef, 'ana-b@t.de');
    const anaH = await as('ana-b@t.de');
    expect((await app.inject({ url: '/api/boards', headers: anaH })).statusCode).toBe(403); // kein Recht
    expect((await app.inject({ url: '/api/permissions', headers: anaH })).statusCode).toBe(403); // nur Chef
    expect((await app.inject({ url: '/api/boards', headers: chef })).statusCode).toBe(200); // Teamleitung: alle Rechte
    expect((await app.inject({ method: 'PUT', url: `/api/users/${ana.id}/permissions`, headers: chef, payload: { permissions: ['ufo'] } })).statusCode).toBe(400);
    const set = await app.inject({ method: 'PUT', url: `/api/users/${ana.id}/permissions`, headers: chef, payload: { permissions: ['boards'] } });
    expect(set.json()).toMatchObject({ permissions: ['boards'], effective: ['boards'] });
    expect((await app.inject({ url: '/api/boards', headers: anaH })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', headers: anaH })).json().permissions).toEqual(['boards']);
    const list = (await app.inject({ url: '/api/permissions', headers: chef })).json();
    expect(list.users.find((u: { id: string }) => u.id === ana.id)).toMatchObject({ role: 'ma', permissions: ['boards'] });

    // Auch die Teamleitung kann sich das Recht ab- und wieder anschalten
    const chefId = (await app.inject({ url: '/api/auth/me', headers: chef })).json().id;
    expect((await app.inject({ method: 'PUT', url: `/api/users/${chefId}/permissions`, headers: chef, payload: { permissions: [] } })).json().effective).toEqual([]);
    expect((await app.inject({ url: '/api/boards', headers: chef })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: `/api/users/${chefId}/permissions`, headers: chef, payload: { permissions: ['boards'] } })).json().effective).toEqual(['boards']);
    expect((await app.inject({ url: '/api/boards', headers: chef })).statusCode).toBe(200);
  });

  it('Boards: privat nur für Besitzer und Mitarbeiter, öffentlich für alle mit Recht; Spalten, Karten, Verschieben, Verantwortliche', async () => {
    const chef = await as('admin@t.de');
    const bea = await mk(chef, 'bea-b@t.de');
    const cem = await mk(chef, 'cem-b@t.de');
    const dan = await mk(chef, 'dan-b@t.de'); // ohne Recht
    for (const u of [bea, cem]) await app.inject({ method: 'PUT', url: `/api/users/${u.id}/permissions`, headers: chef, payload: { permissions: ['boards'] } });
    const bea_ = await as('bea-b@t.de');
    const cem_ = await as('cem-b@t.de');
    const dan_ = await as('dan-b@t.de');

    const created = await app.inject({ method: 'POST', url: '/api/boards', headers: bea_, payload: { name: 'Bea privat' } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    const board = async (h: Record<string, string>) => app.inject({ url: `/api/boards/${id}`, headers: h });
    const first = (await board(bea_)).json();
    expect(first.columns.map((c: { name: string }) => c.name)).toEqual(['To do', 'In Arbeit', 'Erledigt']);
    expect(first.board).toMatchObject({ canManage: true, visibility: 'private' });

    // privat: Cem sieht nichts (404), Dan hat kein Recht (403), die Liste zeigt es nicht
    expect((await board(cem_)).statusCode).toBe(404);
    expect((await board(dan_)).statusCode).toBe(403);
    expect(((await app.inject({ url: '/api/boards', headers: cem_ })).json() as { id: string }[]).some((b) => b.id === id)).toBe(false);
    // auch die Teamleitung sieht fremde private Boards nicht
    expect((await board(chef)).statusCode).toBe(404);

    // Mitarbeiter einladen: nur Besitzer; nur mit Recht
    expect((await app.inject({ method: 'PUT', url: `/api/boards/${id}/members`, headers: cem_, payload: { userIds: [cem.id] } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: `/api/boards/${id}/members`, headers: bea_, payload: { userIds: [dan.id] } })).statusCode).toBe(400); // Dan hat kein Recht
    expect((await app.inject({ method: 'PUT', url: `/api/boards/${id}/members`, headers: bea_, payload: { userIds: [cem.id] } })).statusCode).toBe(200);
    const asCem = (await board(cem_)).json();
    expect(asCem.board.canManage).toBe(false);
    expect(asCem.members.map((m: { id: string }) => m.id)).toEqual([cem.id]);

    // Spalten: anlegen, umbenennen, sortieren; Mitarbeiter darf Inhalt bearbeiten, aber nicht Einstellungen
    const col = (await app.inject({ method: 'POST', url: `/api/boards/${id}/columns`, headers: cem_, payload: { name: 'Review' } })).json();
    expect(col.name).toBe('Review');
    expect((await app.inject({ method: 'PATCH', url: `/api/boards/${id}`, headers: cem_, payload: { name: 'Geklaut' } })).statusCode).toBe(403);
    const cols = (await board(bea_)).json().columns as { id: string }[];
    expect((await app.inject({ method: 'PUT', url: `/api/boards/${id}/columns/order`, headers: bea_, payload: { ids: [cols[3]!.id, cols[0]!.id, cols[1]!.id, cols[2]!.id] } })).statusCode).toBe(200);
    expect(((await board(bea_)).json().columns as { name: string }[]).map((c) => c.name)).toEqual(['Review', 'To do', 'In Arbeit', 'Erledigt']);
    expect((await app.inject({ method: 'PUT', url: `/api/boards/${id}/columns/order`, headers: bea_, payload: { ids: [cols[0]!.id] } })).statusCode).toBe(400);

    // Karten mit Frist und mehreren Verantwortlichen; Verantwortliche müssen Zugriff haben
    const todo = cols[0]!.id;
    const c1 = (await app.inject({ method: 'POST', url: `/api/boards/${id}/cards`, headers: bea_, payload: { columnId: todo, title: 'Erste', dueDate: '2026-12-01', assigneeIds: [bea.id, cem.id], color: 'red' } })).json();
    expect(c1.assigneeIds.sort()).toEqual([bea.id, cem.id].sort());
    expect((await app.inject({ method: 'POST', url: `/api/boards/${id}/cards`, headers: bea_, payload: { columnId: todo, title: 'Böse', assigneeIds: [dan.id] } })).statusCode).toBe(400);
    const c2 = (await app.inject({ method: 'POST', url: `/api/boards/${id}/cards`, headers: bea_, payload: { columnId: todo, title: 'Zweite' } })).json();
    const c3 = (await app.inject({ method: 'POST', url: `/api/boards/${id}/cards`, headers: bea_, payload: { columnId: todo, title: 'Dritte' } })).json();

    // Verschieben: c3 an den Anfang der Spalte „In Arbeit“, danach c1 dazwischen
    const doing = cols[1]!.id;
    expect((await app.inject({ method: 'POST', url: `/api/boards/${id}/cards/${c3.id}/move`, headers: cem_, payload: { columnId: doing, index: 0 } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/boards/${id}/cards/${c1.id}/move`, headers: cem_, payload: { columnId: doing, index: 0 } })).statusCode).toBe(200);
    const after = (await board(bea_)).json().cards as { id: string; columnId: string; position: number; title: string }[];
    const inDoing = after.filter((c) => c.columnId === doing).sort((a, b) => a.position - b.position).map((c) => c.title);
    expect(inDoing).toEqual(['Erste', 'Dritte']);
    expect(after.filter((c) => c.columnId === todo).map((c) => c.title)).toEqual(['Zweite']);

    // Änderungen: Frist entfernen, erledigt, Verantwortliche ändern
    const upd = (await app.inject({ method: 'PATCH', url: `/api/boards/${id}/cards/${c2.id}`, headers: cem_, payload: { dueDate: '2026-11-30', done: true, assigneeIds: [cem.id] } })).json();
    expect(upd).toMatchObject({ dueDate: '2026-11-30', done: true });

    // Meine Aufgaben: nur offene Karten, bei denen ich verantwortlich bin
    const mine = (await app.inject({ url: '/api/boards/my-tasks', headers: cem_ })).json() as { title: string; boardName: string }[];
    expect(mine.map((t) => t.title)).toEqual(['Erste']); // „Zweite“ ist erledigt
    expect(mine[0]!.boardName).toBe('Bea privat');

    // Mitarbeiter entfernen: Zugriff weg, Verantwortlichkeit weg
    await app.inject({ method: 'PUT', url: `/api/boards/${id}/members`, headers: bea_, payload: { userIds: [] } });
    expect((await board(cem_)).statusCode).toBe(404);
    expect(((await board(bea_)).json().cards as { id: string; assigneeIds: string[] }[]).find((c) => c.id === c1.id)!.assigneeIds).toEqual([bea.id]);

    // Öffentlich: jeder mit Recht darf bearbeiten, auch ohne Einladung
    await app.inject({ method: 'PATCH', url: `/api/boards/${id}`, headers: bea_, payload: { visibility: 'public' } });
    expect((await board(cem_)).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/boards/${id}/cards`, headers: cem_, payload: { columnId: todo, title: 'Von Cem' } })).statusCode).toBe(201);
    expect((await board(dan_)).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/boards/${id}`, headers: cem_ })).statusCode).toBe(403); // löschen nur der Besitzer

    // „Ohne Zuordnung“: Karte ohne Spalte anlegen, in eine Spalte und zurück verschieben; beim Löschen einer Spalte bleiben die Karten erhalten
    const free = (await app.inject({ method: 'POST', url: `/api/boards/${id}/cards`, headers: bea_, payload: { title: 'Ohne Spalte' } })).json();
    expect(free.columnId).toBeNull();
    expect((await app.inject({ method: 'POST', url: `/api/boards/${id}/cards/${free.id}/move`, headers: bea_, payload: { columnId: doing, index: 0 } })).statusCode).toBe(200);
    expect((await board(bea_)).json().cards.find((c: { id: string }) => c.id === free.id).columnId).toBe(doing);
    expect((await app.inject({ method: 'DELETE', url: `/api/boards/${id}/columns/${doing}`, headers: bea_ })).statusCode).toBe(200);
    expect((await board(bea_)).json().cards.find((c: { id: string }) => c.id === free.id).columnId).toBeNull(); // Karte bleibt, jetzt ohne Zuordnung
    expect((await app.inject({ method: 'POST', url: `/api/boards/${id}/cards/${free.id}/move`, headers: bea_, payload: { columnId: null, index: 0 } })).statusCode).toBe(200);

    // Karte löschen, Board löschen
    expect((await app.inject({ method: 'DELETE', url: `/api/boards/${id}/cards/${c3.id}`, headers: bea_ })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/api/boards/${id}`, headers: bea_ })).statusCode).toBe(200);
    expect((await board(bea_)).statusCode).toBe(404);
  });
  it('Gebührenverordnung: auf Änderungen prüfen, übernehmen, zurücksetzen', async () => {
    const chef = await as('admin@t.de');
    const ma = await as('emp@t.de');
    await app.inject({ method: 'PUT', url: `/api/users/${(await app.inject({ url: '/api/auth/me', headers: chef })).json().id}/permissions`, headers: chef, payload: { permissions: ['boards', 'invoices'] } });
    const { readFileSync } = await import('node:fs');
    const { setLawFetcher, unzipFirstXml } = await import('../src/lib/stbvvUpdate.js');
    const xml = readFileSync(new URL('./fixtures/stbgebv.xml', import.meta.url), 'utf8'); // offizielles XML (gesetze-im-internet.de)
    const changedXml = xml.replace(/(<entry VJ="1" rowsep="0">)\s+31(<\/entry>)/, '$1 32$2');
    expect(changedXml).not.toBe(xml);
    try {
      // Mitarbeiter ohne Chefrecht dürfen nicht prüfen
      expect((await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/check', headers: ma, payload: {} })).statusCode).toBe(403);
      // Unveränderte Tabellen: kein Unterschied bei den Tabellen
      setLawFetcher(async () => xml);
      const same = (await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/check', headers: chef, payload: {} })).json();
      expect(same.tableDiffs.every((d: { changed: boolean }) => !d.changed)).toBe(true);
      expect(same.fassung).toBe('BGBl. 2025 I Nr. 105');
      expect(same.paragraphsChanged).toEqual([]);
      // Geänderte Tabelle A: Unterschied erkannt, übernehmen
      setLawFetcher(async () => changedXml);
      const chk = (await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/check', headers: chef, payload: {} })).json();
      expect(chk.changed).toBe(true);
      expect(chk.tableDiffs.find((d: { table: string }) => d.table === 'A')).toMatchObject({ changed: true, rowsChanged: 1 });
      expect((await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/apply', headers: chef, payload: { expect: 'falsch' } })).statusCode).toBe(409);
      expect((await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/apply', headers: chef, payload: { expect: chk.expect } })).statusCode).toBe(200);
      const fee = (await app.inject({ url: '/api/invoicing/stbvv/fee?table=A&value=300&tenth=10', headers: chef })).json();
      expect(fee.fullFeeCents).toBe(3200);
      const tbl = (await app.inject({ url: '/api/invoicing/stbvv/tables', headers: chef })).json();
      expect(tbl.custom).toBe(true);
      // Löschen und neu laden: ersetzt die gespeicherte Fassung ohne Vergleich; bei Fehler bleibt sie bestehen
      expect((await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/reload', headers: ma, payload: {} })).statusCode).toBe(403);
      setLawFetcher(async () => { throw new Error('offline'); });
      expect((await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/reload', headers: chef, payload: {} })).statusCode).toBeGreaterThanOrEqual(500);
      expect((await app.inject({ url: '/api/invoicing/stbvv/fee?table=A&value=300&tenth=10', headers: chef })).json().fullFeeCents).toBe(3200);
      setLawFetcher(async () => xml);
      const rl = await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/reload', headers: chef, payload: {} });
      expect(rl.statusCode).toBe(200); expect(rl.json().reloaded).toBe(true);
      expect((await app.inject({ url: '/api/invoicing/stbvv/fee?table=A&value=300&tenth=10', headers: chef })).json().fullFeeCents).toBe(3100);
      expect((await app.inject({ url: '/api/invoicing/stbvv/tables', headers: chef })).json().custom).toBe(true);
      // Zurücksetzen auf die eingebaute Fassung
      expect((await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/reset', headers: chef, payload: {} })).statusCode).toBe(200);
      expect((await app.inject({ url: '/api/invoicing/stbvv/fee?table=A&value=300&tenth=10', headers: chef })).json().fullFeeCents).toBe(3100);
      // Unlesbare Seite wird abgelehnt
      setLawFetcher(async () => '<dokumente>nichts</dokumente>');
      expect((await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/check', headers: chef, payload: {} })).statusCode).toBe(422);
      // Quelle nicht erreichbar: klare Fehlermeldung (502)
      const { HttpError } = await import('../src/lib/http.js');
      setLawFetcher(async () => { throw new HttpError(502, 'gesetze-im-internet.de ist nicht erreichbar (test).', 'upstream'); });
      const down = await app.inject({ method: 'POST', url: '/api/invoicing/stbvv/check', headers: chef, payload: {} });
      expect(down.statusCode).toBe(502); expect(down.json().error).toContain('nicht erreichbar');
      // ZIP (gespeichert und deflate) wird entpackt
      const { deflateRawSync } = await import('node:zlib');
      const zip = (data: Buffer, method: 0 | 8) => {
        const body = method === 8 ? deflateRawSync(data) : data, name = Buffer.from('BJNR014420981.xml');
        const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
        const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(0, 42);
        const eo = Buffer.alloc(22); eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(1, 10); eo.writeUInt32LE(46 + name.length, 12); eo.writeUInt32LE(30 + name.length + body.length, 16);
        return Buffer.concat([lh, name, body, ch, name, eo]);
      };
      const raw = Buffer.from(xml);
      expect(unzipFirstXml(zip(raw, 8))).toBe(xml);
      expect(unzipFirstXml(zip(raw, 0))).toBe(xml);
      expect(() => unzipFirstXml(Buffer.from('kein zip'))).toThrow();
    } finally { setLawFetcher(null); }
  });
  it('Rechnungen: Gesamtrabatt wird anteilig auf die Steuersätze verteilt', async () => {
    const { invoiceTotals } = await import('../src/lib/invoiceCalc.js');
    const items = [{ quantity: 1, unitPriceCents: 54120, discountPct: 0, taxRate: 19 }, { quantity: 1, unitPriceCents: 10000, discountPct: 0, taxRate: 7 }];
    const t = invoiceTotals(items, false, { pct: 10, cents: 0 });
    expect(t).toMatchObject({ subtotalCents: 64120, discountAmountCents: 6412, netCents: 57708 });
    expect(t.breakdown.map((b) => b.netCents)).toEqual([48708, 9000]);
    expect(t.grossCents).toBe(57708 + Math.round(48708 * 0.19) + Math.round(9000 * 0.07));
    expect(invoiceTotals(items, false, { pct: 0, cents: 99999999 }).netCents).toBe(0); // nie mehr als die Summe
    expect(invoiceTotals(items, false, { pct: 0, cents: 1000 }).discountAmountCents).toBe(1000);
    expect(invoiceTotals(items, true).netCents).toBe(64120);
  });
  it('Rechnungen: PDF-Archiv mit Prüfsumme, Verkettung, Signatur und Stornorechnung', async () => {
    const chef = await as('admin@t.de');
    await app.inject({ method: 'PUT', url: `/api/users/${(await app.inject({ url: '/api/auth/me', headers: chef })).json().id}/permissions`, headers: chef, payload: { permissions: ['boards', 'invoices', 'invoices_approve', 'invoices_send'] } });
    const cust = (await app.inject({ method: 'POST', url: '/api/invoicing/customers', headers: chef, payload: { name: 'Archiv GmbH', street: 'Weg 1', zip: '50667', city: 'Köln', email: 'a@archiv.example' } })).json();
    const mk = async (cents: number) => {
      const d = (await app.inject({ method: 'POST', url: '/api/invoicing/invoices', headers: chef, payload: { customerId: cust.id, issueDate: '2026-12-17', discountPct: 10, items: [{ title: 'Beratung', quantity: 2, unit: 'Std.', unitPriceCents: cents, taxRate: 19 }] } })).json();
      const fz = await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${d.id}/finalize`, headers: chef }); if (fz.statusCode !== 200) console.log('FIN', fz.body); return fz.json();
    };
    // ohne Zertifikat: archiviert und mit Prüfsumme versehen, unverändert abrufbar
    const a = await mk(10000);
    expect(a.pdfSha256).toMatch(/^[0-9a-f]{64}$/); expect(a.pdfSignedBy).toBeNull();
    const pdfA = await app.inject({ url: `/api/invoicing/invoices/${a.id}/pdf`, headers: chef });
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(pdfA.rawPayload).digest('hex')).toBe(a.pdfSha256);
    expect((await app.inject({ url: `/api/invoicing/invoices/${a.id}/pdf`, headers: chef })).rawPayload.equals(pdfA.rawPayload)).toBe(true); // immer dieselben Bytes
    expect((await app.inject({ url: `/api/invoicing/invoices/${a.id}/verify`, headers: chef })).json()).toMatchObject({ archived: true, ok: true });
    // hochgeladene Datei erkennen
    const up = (await app.inject({ method: 'POST', url: '/api/invoicing/verify-upload', headers: chef, payload: { fileBase64: pdfA.rawPayload.toString('base64') } })).json();
    expect(up.match).toMatchObject({ number: a.number });
    const edited = Buffer.from(pdfA.rawPayload); edited[edited.length - 40] = edited[edited.length - 40]! ^ 1;
    expect((await app.inject({ method: 'POST', url: '/api/invoicing/verify-upload', headers: chef, payload: { fileBase64: edited.toString('base64') } })).json().match).toBeNull();
    // Zertifikat erzeugen: weitere Rechnungen werden signiert
    const gen = await app.inject({ method: 'POST', url: '/api/invoicing/signing/generate', headers: chef, payload: {} });
    expect(gen.json()).toMatchObject({ configured: true, selfSigned: true });
    const b = await mk(20000);
    expect(b.pdfSignedBy).toContain('Rechnungssiegel');
    const vb = (await app.inject({ url: `/api/invoicing/invoices/${b.id}/verify`, headers: chef })).json();
    expect(vb.problems).toEqual([]);
    expect(vb).toMatchObject({ ok: true, signature: { signed: true, intact: true } });
    // Storno: eigene Nummer, negative Beträge, Bezug, signiertes PDF, E-Rechnung als Gutschrift
    const st = (await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${b.id}/cancel`, headers: chef, payload: { note: 'falscher Betrag' } })).json();
    expect(st.status).toBe('cancelled'); expect(st.stornoNumber).toMatch(/^RE-20\d\d-/);
    const sv = (await app.inject({ url: `/api/invoicing/invoices/${st.stornoId}`, headers: chef })).json();
    expect(sv).toMatchObject({ kind: 'storno', title: 'Stornorechnung', cancelsNumber: b.number, grossCents: -b.grossCents, netCents: -b.netCents, pdfSignedBy: expect.any(String) });
    expect(sv.items[0]).toMatchObject({ quantity: -2 }); expect(sv.can.cancel).toBe(false);
    expect(sv.number).not.toBe(b.number);
    const stXml = (await app.inject({ url: `/api/invoicing/invoices/${st.stornoId}/xrechnung`, headers: chef })).body;
    expect(stXml).toContain('<ram:TypeCode>381</ram:TypeCode>'); expect(stXml).toContain(`<ram:IssuerAssignedID>${b.number}</ram:IssuerAssignedID>`); expect(stXml).toContain(`<ram:DuePayableAmount>${(b.grossCents / 100).toFixed(2)}</ram:DuePayableAmount>`);
    expect((await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${st.stornoId}/cancel`, headers: chef })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: `/api/invoicing/invoices/${st.stornoId}/duplicate`, headers: chef })).statusCode).toBe(409);
    // Gesamtprüfung: alles in Ordnung; nach heimlicher Änderung am Archiv wird es erkannt
    const all = (await app.inject({ url: '/api/invoicing/verify-all', headers: chef })).json();
    expect(all.problems).toEqual([]); expect(all.okCount).toBe(all.total);
    const { invoicePdfs } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const [row] = await handle.db.select().from(invoicePdfs).where(eq(invoicePdfs.invoiceId, b.id));
    const bad = Buffer.from(row!.data); bad[bad.length - 5000] = bad[bad.length - 5000]! ^ 1;
    await expect(handle.db.update(invoicePdfs).set({ data: bad }).where(eq(invoicePdfs.invoiceId, b.id))).rejects.toThrow(); // Datenbank-Sperre: festgeschriebene PDFs sind unveränderlich
    const { sql: rawSql } = await import('drizzle-orm');
    await handle.db.execute(rawSql`ALTER TABLE invoice_pdfs DISABLE TRIGGER invoice_pdfs_immutable`); // nur im Test: Manipulation mit Administratorrechten simulieren
    await handle.db.update(invoicePdfs).set({ data: bad }).where(eq(invoicePdfs.invoiceId, b.id));
    await handle.db.execute(rawSql`ALTER TABLE invoice_pdfs ENABLE TRIGGER invoice_pdfs_immutable`);
    const after = (await app.inject({ url: '/api/invoicing/verify-all', headers: chef })).json();
    expect(after.problems.map((p: { number: string }) => p.number)).toContain(b.number);
    expect((await app.inject({ url: `/api/invoicing/invoices/${b.id}/verify`, headers: chef })).json().ok).toBe(false);
    await handle.db.execute(rawSql`ALTER TABLE invoice_pdfs DISABLE TRIGGER invoice_pdfs_immutable`);
    await handle.db.update(invoicePdfs).set({ data: row!.data }).where(eq(invoicePdfs.invoiceId, b.id));
    await handle.db.execute(rawSql`ALTER TABLE invoice_pdfs ENABLE TRIGGER invoice_pdfs_immutable`);
    // Zertifikat entfernen
    expect((await app.inject({ method: 'DELETE', url: '/api/invoicing/signing', headers: chef })).json().configured).toBe(false);
  }, 60_000);
  it.skipIf(!process.env.MUSTANG_JAR)('E-Rechnung: ZUGFeRD-PDF (PDF/A-3) und XRechnung bestehen den Mustang-Validator', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { renderInvoicePdf } = await import('../src/lib/invoicePdf.js');
    const { buildEInvoiceXml } = await import('../src/lib/invoiceXml.js');
    const { invoiceTotals, itemNetCents } = await import('../src/lib/invoiceCalc.js');
    const { settingsSchema } = await import('../src/lib/invoiceSettings.js');
    const settings = settingsSchema.parse({ company: { name: 'Steuer-Pause', legalForm: 'GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna Beispiel', email: 'rechnung@steuer-pause.example', phone: '030 123456' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' } });
    const raw = [
      { title: 'Einkommensteuererklärung', description: 'inkl. Anlagen', quantity: 1, unit: 'Stk.', unitPriceCents: 39120, discountPct: 0, taxRate: 19, stbvv: { table: 'A', value: 50000, tenth: 3, paragraph: '§ 24 StBVV' } },
      { title: 'Beratung', description: '', quantity: 2.5, unit: 'Std.', unitPriceCents: 15000, discountPct: 10, taxRate: 19, stbvv: null },
      { title: 'Fachbuch', description: '', quantity: 1, unit: 'Stk.', unitPriceCents: 3333, discountPct: 0, taxRate: 7, stbvv: null },
    ];
    for (const small of [false, true]) {
      const items = raw.map((i) => ({ ...i, netCents: itemNetCents(i) }));
      const t = invoiceTotals(items, small, { pct: 5, cents: 0 });
      const inv = { number: 'RE-2026-0001', status: 'open', title: 'Rechnung', reference: '', intro: 'Hallo', outro: 'Danke', issueDate: '2026-12-15', serviceFrom: '2026-11-01', serviceTo: '2026-11-30', dueDate: '2026-12-29', smallBusiness: small,
        customer: { number: 'K-1001', name: 'Müller GmbH', street: 'Hauptstr. 5', zip: '50667', city: 'Köln', country: 'Deutschland' }, items,
        totals: { subtotalCents: t.subtotalCents, discountAmountCents: t.discountAmountCents, discountPct: 5, netCents: t.netCents, taxCents: t.taxCents, grossCents: t.grossCents, breakdown: t.breakdown } };
      const input = { settings, invoice: inv as never, customerExtra: { email: 'einkauf@mueller.example' } };
      const zf = buildEInvoiceXml(input, 'zugferd');
      const xr = buildEInvoiceXml(input, 'xrechnung');
      const dir = mkdtempSync(join(tmpdir(), 'einv-'));
      writeFileSync(join(dir, 'a.pdf'), await renderInvoicePdf(settings, inv as never, undefined, zf));
      writeFileSync(join(dir, 'x.xml'), xr);
      for (const f of ['a.pdf', 'x.xml']) {
        const out = execFileSync('java', ['-jar', process.env.MUSTANG_JAR!, '--action', 'validate', '--source', join(dir, f), '--disable-file-logging'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        expect(out, `${f} (Kleinunternehmer: ${small})`).toContain('<summary status="valid"/>');
        expect(out).not.toContain('status="invalid"');
      }
    }
  }, 120_000);
  it.skipIf(!process.env.MUSTANG_JAR)('E-Rechnung: signiertes ZUGFeRD-PDF und Stornorechnung (Gutschrift 381) bestehen den Mustang-Validator', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { renderInvoicePdf } = await import('../src/lib/invoicePdf.js');
    const { buildEInvoiceXml } = await import('../src/lib/invoiceXml.js');
    const { invoiceTotals, itemNetCents } = await import('../src/lib/invoiceCalc.js');
    const { settingsSchema } = await import('../src/lib/invoiceSettings.js');
    const { generateSelfSigned, signPdf } = await import('../src/lib/pdfSign.js');
    const settings = settingsSchema.parse({ company: { name: 'Steuer-Pause', legalForm: 'GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna Beispiel', email: 'a@s.example', phone: '030 123' }, bank: { iban: 'DE89370400440532013000' } });
    const raw = [{ quantity: -2, unitPriceCents: 10000, discountPct: 0, taxRate: 19 }, { quantity: -1, unitPriceCents: 5000, discountPct: 10, taxRate: 7 }];
    const t = invoiceTotals(raw, false, { pct: 10, cents: 0 });
    const inv = { number: 'RE-2', status: 'cancelled', storno: { number: 'RE-1', date: '2026-12-01' }, title: 'Stornorechnung', reference: '', intro: 'Storno.', outro: '', issueDate: '2026-12-15', serviceFrom: null, serviceTo: null, dueDate: null, smallBusiness: false,
      customer: { name: 'Kunde', street: 'Weg 2', zip: '50667', city: 'Köln', country: 'Deutschland' }, items: raw.map((r, k) => ({ title: `P${k}`, description: '', unit: 'Std.', ...r, netCents: itemNetCents(r) })),
      totals: { subtotalCents: t.subtotalCents, discountAmountCents: t.discountAmountCents, discountPct: 10, netCents: t.netCents, taxCents: t.taxCents, grossCents: t.grossCents, breakdown: t.breakdown } };
    const xml = buildEInvoiceXml({ settings, invoice: inv, customerExtra: { email: 'k@x.example' } }, 'zugferd');
    const xr = buildEInvoiceXml({ settings, invoice: inv, customerExtra: { email: 'k@x.example' } }, 'xrechnung');
    const g = generateSelfSigned('Steuer-Pause', 'pw');
    const dir = mkdtempSync(join(tmpdir(), 'mustang-'));
    writeFileSync(join(dir, 'storno-signiert.pdf'), await signPdf(await renderInvoicePdf(settings, inv, undefined, xml), g.p12, 'pw', 'Test', 'Steuer-Pause'));
    writeFileSync(join(dir, 'storno-xrechnung.xml'), xr);
    for (const f of ['storno-signiert.pdf', 'storno-xrechnung.xml']) {
      const out = execFileSync('java', ['-jar', process.env.MUSTANG_JAR!, '--action', 'validate', '--source', join(dir, f), '--disable-file-logging'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      expect(out, f).toContain('<summary status="valid"/>');
      expect(out, f).not.toContain('status="invalid"');
    }
  }, 120_000);
});

describe('Arbeitsblock mit mehreren Tätigkeiten', () => {
  it('teilt 08:00–14:00 mit 30 Min. Pause auf zwei Mandanten auf, gruppiert per blockId, ersetzt und löscht den Block', async () => {
    const ma = (await login('emp@t.de')).headers;
    const cl = (await app.inject({ url: '/api/clients', headers: ma })).json();
    const list = (cl.items ?? cl) as { id: string; kind: string }[];
    const internal = list.find((c) => c.kind === 'internal')!;
    const svcs = (await app.inject({ url: `/api/clients/${internal.id}/services`, headers: ma })).json() as { id: string }[];
    const [s1, s2] = [svcs[0]!.id, svcs[1]?.id ?? svcs[0]!.id];
    const day = '2027-05-04';
    const mk = await app.inject({ method: 'POST', url: '/api/time/entries', headers: ma, payload: {
      startedAt: `${day}T06:00:00Z`, endedAt: `${day}T12:00:00Z`, breaks: [{ at: `${day}T09:00:00Z`, minutes: 30 }],
      activities: [{ clientId: internal.id, serviceId: s1, minutes: 180 }, { clientId: internal.id, serviceId: s2 }] } });
    expect(mk.statusCode, mk.body).toBe(201);
    const parts = mk.json().parts as { id: string; blockId: string; startedAt: string; endedAt: string }[];
    expect(new Set(parts.map((p) => p.blockId)).size).toBe(1);
    expect(parts[0]!.blockId).toBeTruthy();
    const mins = parts.reduce((m, p) => m + (new Date(p.endedAt).getTime() - new Date(p.startedAt).getTime()) / 60_000, 0);
    expect(mins).toBe(330); // 6 h minus 30 Min. Pause
    // Block ersetzen: jetzt 3 Tätigkeiten
    const rep = await app.inject({ method: 'PATCH', url: `/api/time/entries/${parts[0]!.id}`, headers: ma, payload: {
      replaceBlock: true, startedAt: `${day}T06:00:00Z`, endedAt: `${day}T12:00:00Z`, breaks: [{ at: `${day}T09:00:00Z`, minutes: 30 }],
      activities: [{ clientId: internal.id, serviceId: s1, minutes: 60 }, { clientId: internal.id, serviceId: s2, minutes: 120 }, { clientId: internal.id, serviceId: s1 }] } });
    expect(rep.statusCode, rep.body).toBe(200);
    const after = (await app.inject({ url: `/api/time/entries?from=${day}T00:00:00Z&to=${day}T23:59:59Z`, headers: ma })).json() as { blockId: string; startedAt: string; endedAt: string }[];
    const mine = after.filter((e) => e.blockId === parts[0]!.blockId);
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(mine.reduce((m, p) => m + (new Date(p.endedAt).getTime() - new Date(p.startedAt).getTime()) / 60_000, 0)).toBe(330);
    // ganzen Block löschen
    const del = await app.inject({ method: 'DELETE', url: `/api/time/entries/${parts[0]!.id}?block=true`, headers: ma });
    expect(del.statusCode).toBe(200); expect(del.json().deleted).toBe(mine.length);
    const gone = (await app.inject({ url: `/api/time/entries?from=${day}T00:00:00Z&to=${day}T23:59:59Z`, headers: ma })).json() as unknown[];
    expect(gone.length).toBe(after.length - mine.length);
  });
});

describe('Zeit auf Mitarbeiter buchen (nur Chef)', () => {
  it('Chef setzt aboutUserId, Mitarbeiter bekommen 403, unbekannte Person 400', async () => {
    const chef = (await login('admin@t.de')).headers;
    const ma = (await login('emp@t.de')).headers;
    const list = ((await app.inject({ url: '/api/clients', headers: chef })).json().items ?? []) as { id: string; kind: string }[];
    const internal = list.find((c) => c.kind === 'internal')!;
    const svc = (await app.inject({ url: `/api/clients/${internal.id}/services`, headers: chef })).json()[0] as { id: string };
    const users = (await app.inject({ url: '/api/users', headers: chef })).json() as { id: string; email: string }[];
    const empId = users.find((u) => u.email === 'emp@t.de')!.id;
    const day = '2027-06-08';
    const mk = (headers: object, about: string | null, h: number) => app.inject({ method: 'POST', url: '/api/time/entries', headers: headers as never, payload: { startedAt: `${day}T${String(h).padStart(2, '0')}:00:00Z`, endedAt: `${day}T${String(h).padStart(2, '0')}:45:00Z`, clientId: internal.id, serviceId: svc.id, aboutUserId: about } });
    const ok = await mk(chef, empId, 6); expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().aboutUserId).toBe(empId);
    expect((await mk(ma, empId, 8)).statusCode).toBe(403);
    expect((await mk(chef, '00000000-0000-4000-8000-000000000000', 10)).statusCode).toBe(400);
    expect((await mk(ma, null, 12)).statusCode).toBe(201);
  });
});

describe('Extra Arbeit', () => {
  it('jeder Mandant hat „Extra Arbeit“ (extra=true); die Rechnungsstellung listet sie zusätzlich oben', async () => {
    const chef = (await login('admin@t.de')).headers;
    const m = (await app.inject({ method: 'POST', url: '/api/clients', headers: chef, payload: { name: 'Extra GmbH', number: '88431' } })).json();
    expect(m.id, JSON.stringify(m)).toBeTruthy();
    const svcs = (await app.inject({ url: `/api/clients/${m.id}/services`, headers: chef })).json() as { id: string; name: string; extra: boolean }[];
    const extra = svcs.find((s) => s.name === 'Extra Arbeit')!; const fibu = svcs.find((s) => s.name === 'Finanzbuchhaltung')!;
    expect(extra.extra, JSON.stringify(svcs)).toBe(true); expect(fibu.extra).toBe(false);
    const book = (svc: string, h: number) => app.inject({ method: 'POST', url: '/api/time/entries', headers: chef, payload: { startedAt: `2027-07-05T${String(h).padStart(2, '0')}:00:00Z`, endedAt: `2027-07-05T${String(h).padStart(2, '0')}:30:00Z`, clientId: m.id, serviceId: svc, description: svc === extra.id ? 'Sonderwunsch' : '' } });
    const e1 = await book(fibu.id, 6); const e2 = await book(extra.id, 8);
    expect(e1.statusCode).toBe(201); expect(e2.statusCode).toBe(201);
    const list = (await app.inject({ url: '/api/time/entries?from=2027-07-05T00:00:00Z&to=2027-07-05T23:59:59Z', headers: chef })).json() as { serviceExtra: boolean; description: string }[];
    expect(list.find((x) => x.description === 'Sonderwunsch')?.serviceExtra).toBe(true);
    const cust = (await app.inject({ method: 'POST', url: '/api/invoicing/customers/from-client', headers: chef, payload: { clientId: m.id } })).json();
    const t = (await app.inject({ url: `/api/invoicing/customers/${cust.id}/times`, headers: chef })).json();
    expect(t.entries).toHaveLength(2); // vollständige Liste enthält beide
    expect(t.extraEntries).toHaveLength(1); expect(t.extraEntries[0].description).toBe('Sonderwunsch');
    expect(t.extraMinutes).toBe(30);
    expect(t.entries.find((x: { extra: boolean }) => x.extra)).toBeTruthy();
  });
});
