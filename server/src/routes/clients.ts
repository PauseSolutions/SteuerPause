import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { clientAccess, clients, clientServices, timeEntries, users } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { assertClientAccess, clientScope, userResolver, visibleClients } from '../lib/clientAccess.js';
import { clientsWithInvoices } from '../lib/clientGuard.js';
import { HttpError, uuid } from '../lib/http.js';

/** Standard-Leistungen, die jeder neue Mandant bekommt (später aus dem DATEV-Sync) */
export const DEFAULT_SERVICES = ['Buchhaltung', 'Jahresabschluss', 'Lohn & Gehalt', 'Steuererklärungen', 'Beratung'];

const contactShape = { street: z.string().trim().max(120), zip: z.string().trim().max(10), city: z.string().trim().max(80), country: z.string().trim().max(60), email: z.string().trim().max(120), phone: z.string().trim().max(40) };
const BRANCHES = ['Bäckerei', 'Elektro', 'Autohaus', 'Praxis', 'Tischlerei', 'Gasthaus', 'Metallbau', 'Friseursalon', 'Blumenhaus', 'Architekturbüro', 'IT-Service', 'Immobilien', 'Spedition', 'Gartenbau', 'Fahrschule'];
const SURNAMES = ['Müller', 'Schmidt', 'Schneider', 'Fischer', 'Weber', 'Meyer', 'Wagner', 'Becker', 'Schulz', 'Hoffmann', 'Schäfer', 'Koch', 'Bauer', 'Richter', 'Klein', 'Wolf', 'Schröder', 'Neumann', 'Schwarz', 'Zimmermann', 'Braun', 'Krüger', 'Hofmann', 'Hartmann', 'Lange', 'Schmitt', 'Werner', 'Krause', 'Meier', 'Lehmann', 'Schmid', 'Schulze', 'Maier', 'Köhler', 'Herrmann', 'König', 'Walter', 'Mayer', 'Huber', 'Kaiser', 'Fuchs', 'Peters', 'Lang', 'Scholz', 'Möller', 'Weiß', 'Jung', 'Hahn', 'Schubert', 'Vogel', 'Friedrich', 'Keller', 'Günther', 'Frank', 'Berger', 'Winkler', 'Roth', 'Beck', 'Lorenz', 'Baumann'];
const LEGAL = ['GmbH', 'KG', 'e.K.', 'GbR', 'UG', 'OHG', 'GmbH & Co. KG', 'AG'];

/** Erfundener Mandantenname Nr. i (eindeutig für i < 900) */
const STREETS = ['Hauptstraße', 'Bahnhofstraße', 'Gartenweg', 'Schulstraße', 'Lindenallee', 'Marktplatz', 'Industriestraße', 'Am Hafen', 'Kirchgasse', 'Ringstraße'];
const TOWNS: [string, string][] = [['20095', 'Hamburg'], ['10115', 'Berlin'], ['80331', 'München'], ['50667', 'Köln'], ['60311', 'Frankfurt am Main'], ['70173', 'Stuttgart'], ['30159', 'Hannover'], ['24103', 'Kiel'], ['28195', 'Bremen'], ['01067', 'Dresden']];
const slug = (t: string) => t.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** Erfundene, aber vollständige Anschrift und Kontaktdaten zu Testmandant Nr. i (damit E-Rechnungen möglich sind) */
export const demoContact = (i: number, name: string) => {
  const [zip, city] = TOWNS[(i * 3 + Math.floor(i / 5)) % TOWNS.length]!;
  return { street: `${STREETS[(i * 7 + Math.floor(i / 3)) % STREETS.length]} ${1 + ((i * 13) % 97)}`, zip, city, country: 'Deutschland', email: `buero@${slug(name.replace(/ (GmbH|KG|e\.K\.|GbR|UG|OHG|AG)\b.*$/, ''))}.example`, phone: `040 ${String(100000 + ((i * 7919) % 900000))}` };
};

export const demoName = (i: number) => `${BRANCHES[Math.floor(i / SURNAMES.length) % BRANCHES.length]} ${SURNAMES[i % SURNAMES.length]} ${LEGAL[(i * 5 + Math.floor(i / 7)) % LEGAL.length]}`;

const nameSchema = z.string().trim().min(1, 'Bitte einen Namen angeben').max(200);
const numberSchema = z.string().trim().max(20).nullish().transform((v) => v || null);

const chunked = <T>(a: T[], n = 200): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

export function clientRoutes(db: Db) {
  const dupeNumber = () => new HttpError(409, 'Diese Mandantennummer ist schon vergeben', 'name_taken');

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());
    const chef = { preHandler: requireRole('chef') };

    /**
     * Suche mit Nachladen (für das Auswahlfeld): `q` sucht im Namen und in der Nummer, `limit`/`offset` blättern.
     * Der Eintrag „Intern“ steht immer zuerst. Archivierte Mandanten nur mit `inactive=1`.
     */
    app.get('/clients', async (req) => {
      const q = z.object({ q: z.string().trim().max(100).optional(), limit: z.coerce.number().int().min(1).max(100).default(30), offset: z.coerce.number().int().min(0).default(0), inactive: z.enum(['0', '1']).default('0'), mine: z.enum(['0', '1']).default('0') }).parse(req.query);
      const me = req.user!.id;
      const scope = await clientScope(db, req.user!);
      const term = q.q?.replace(/[%_\\]/g, (m) => `\\${m}`);
      const where = and(
        visibleClients(scope),
        q.inactive === '1' ? undefined : eq(clients.active, true),
        q.mine === '1' ? or(eq(clients.ownerId, me), eq(clients.kind, 'internal')) : undefined,
        term ? or(ilike(clients.name, `%${term}%`), ilike(sql`coalesce(${clients.number}, '')`, `${term}%`)) : undefined,
      );
      const rank = term ? sql`(case when ${clients.number} = ${q.q} then 0 when ${clients.name} ilike ${`${term}%`} then 1 else 2 end)` : undefined;
      const [items, counted] = await Promise.all([
        db
          .select({ id: clients.id, kind: clients.kind, number: clients.number, name: clients.name, active: clients.active, source: clients.source, ownerId: clients.ownerId, street: clients.street, zip: clients.zip, city: clients.city, email: clients.email, phone: clients.phone, mine: sql<boolean>`coalesce(${clients.ownerId} = ${me}, false)`, ownerName: sql<string | null>`(select u.name from users u where u.id = clients.owner_id)`, serviceCount: sql<number>`(select count(*)::int from client_services s where s.client_id = clients.id and s.active)` })
          .from(clients)
          .where(where)
          .orderBy(...[desc(sql`${clients.kind} = 'internal'`), desc(sql`coalesce(${clients.ownerId} = ${me}, false)`), ...(rank ? [rank] : []), asc(clients.name)])
          .limit(q.limit + 1)
          .offset(q.offset),
        db.select({ n: sql<number>`count(*)::int` }).from(clients).where(where),
      ]);
      return { items: items.slice(0, q.limit), total: counted[0]?.n ?? 0, hasMore: items.length > q.limit };
    });

    /** „Zuletzt verwendet“: die letzten Kombinationen aus Mandant und Leistung der angemeldeten Person (für Ein-Klick-Erfassung) */
    app.get('/clients/recent', async (req) => {
      const visible = visibleClients(await clientScope(db, req.user!));
      const rows = await db
        .select({ clientId: timeEntries.clientId, serviceId: timeEntries.serviceId, clientName: clients.name, clientNumber: clients.number, kind: clients.kind, serviceName: clientServices.name, at: sql<Date>`max(${timeEntries.startedAt})` })
        .from(timeEntries)
        .innerJoin(clients, eq(clients.id, timeEntries.clientId))
        .innerJoin(clientServices, eq(clientServices.id, timeEntries.serviceId))
        .where(and(eq(timeEntries.userId, req.user!.id), eq(clients.active, true), eq(clientServices.active, true), visible))
        .groupBy(timeEntries.clientId, timeEntries.serviceId, clients.name, clients.number, clients.kind, clientServices.name)
        .orderBy(desc(sql`max(${timeEntries.startedAt})`))
        .limit(8);
      const recent = rows.map(({ at: _at, ...r }) => ({ ...r, reason: 'recent' as const }));
      if (recent.length >= 8) return recent;
      /* Noch wenig Verlauf (z. B. neue Kollegin): mit den eigenen Mandanten auffüllen, jeweils mit der ersten Leistung */
      const seen = new Set(recent.map((r) => r.clientId));
      const own = await db
        .select({ clientId: clients.id, clientName: clients.name, clientNumber: clients.number, kind: clients.kind, serviceId: clientServices.id, serviceName: clientServices.name })
        .from(clients)
        .innerJoin(clientServices, and(eq(clientServices.clientId, clients.id), eq(clientServices.active, true)))
        .where(and(eq(clients.ownerId, req.user!.id), eq(clients.active, true), visible))
        .orderBy(asc(clients.name), asc(clientServices.sort))
        .limit(200);
      const firstPer = new Map<string, (typeof own)[number]>();
      for (const o of own) if (!seen.has(o.clientId) && !firstPer.has(o.clientId)) firstPer.set(o.clientId, o);
      return [...recent, ...[...firstPer.values()].slice(0, 8 - recent.length).map((o) => ({ ...o, reason: 'own' as const }))];
    });

    /** Leistungen (bzw. interne Kategorien) eines Mandanten; für Chefs mit archivierten und Anzahl der Buchungen */
    app.get('/clients/:id/services', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const all = req.user!.role === 'chef' && (req.query as { all?: string }).all === '1';
      await assertClientAccess(db, req.user!, id);
      const [c] = await db.select().from(clients).where(eq(clients.id, id));
      if (!c) throw new HttpError(404, 'Mandant nicht gefunden');
      return db
        .select({ id: clientServices.id, name: clientServices.name, sort: clientServices.sort, active: clientServices.active, entryCount: sql<number>`(select count(*)::int from time_entries te where te.service_id = client_services.id)` })
        .from(clientServices)
        .where(and(eq(clientServices.clientId, id), all ? undefined : eq(clientServices.active, true)))
        .orderBy(asc(clientServices.sort), asc(clientServices.name));
    });

    app.post('/clients', chef, async (req, reply) => {
      const body = z.object({ name: nameSchema, number: numberSchema, ownerId: uuid.nullish().transform((v) => v ?? null), ...contactShape }).partial({ street: true, zip: true, city: true, country: true, email: true, phone: true }).parse(req.body);
      if (body.number && (await db.select({ id: clients.id }).from(clients).where(eq(clients.number, body.number))).length) throw dupeNumber();
      const created = await db.transaction(async (tx) => {
        const [c] = await tx.insert(clients).values({ kind: 'client', name: body.name, number: body.number, ownerId: body.ownerId, street: body.street, zip: body.zip, city: body.city, country: body.country, email: body.email, phone: body.phone }).returning();
        await tx.insert(clientServices).values(DEFAULT_SERVICES.map((name, i) => ({ clientId: c!.id, name, sort: i })));
        return c!;
      });
      return reply.code(201).send(created);
    });

    app.patch('/clients/:id', chef, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z.object({ name: nameSchema, number: numberSchema, active: z.boolean(), ownerId: uuid.nullable(), ...contactShape }).partial().parse(req.body);
      const [cur] = await db.select().from(clients).where(eq(clients.id, id));
      if (!cur) throw new HttpError(404, 'Mandant nicht gefunden');
      if (cur.kind === 'internal' && body.active === false) throw new HttpError(409, '„Intern“ kann nicht archiviert werden', 'conflict');
      if (body.number && (await db.select({ id: clients.id }).from(clients).where(and(eq(clients.number, body.number), ne(clients.id, id)))).length) throw dupeNumber();
      if (body.number !== undefined && body.number !== cur.number && (await clientsWithInvoices(db)).has(id)) throw new HttpError(409, 'Zu diesem Mandanten gibt es Rechnungen – die Mandantennummer kann nicht mehr geändert werden.', 'conflict');
      if (!Object.keys(body).length) throw new HttpError(400, 'Keine Änderung angegeben');
      const [c] = await db.update(clients).set(body).where(eq(clients.id, id)).returning();
      return c;
    });

    /** Löschen nur ohne Buchungen – sonst archivieren (alte Zeiten behalten ihren Mandanten) */
    app.delete('/clients/:id', chef, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const [cur] = await db.select().from(clients).where(eq(clients.id, id));
      if (!cur) throw new HttpError(404, 'Mandant nicht gefunden');
      if (cur.kind === 'internal') throw new HttpError(409, '„Intern“ kann nicht gelöscht werden', 'conflict');
      const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(timeEntries).where(eq(timeEntries.clientId, id))) as [{ n: number }];
      if (n > 0) throw new HttpError(409, `Zu diesem Mandanten gibt es ${n} gebuchte Zeiten – er kann nur archiviert werden.`, 'conflict');
      if ((await clientsWithInvoices(db)).has(id)) throw new HttpError(409, 'Zu diesem Mandanten gibt es Rechnungen – er kann nur archiviert werden.', 'conflict');
      await db.delete(clients).where(eq(clients.id, id));
      return { ok: true };
    });

    app.post('/clients/:id/services', chef, async (req, reply) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z.object({ name: nameSchema }).parse(req.body);
      const [c] = await db.select({ id: clients.id }).from(clients).where(eq(clients.id, id));
      if (!c) throw new HttpError(404, 'Mandant nicht gefunden');
      const dupe = (await db.select({ id: clientServices.id }).from(clientServices).where(and(eq(clientServices.clientId, id), ilike(clientServices.name, body.name.replace(/[%_\\]/g, (m) => `\\${m}`))))).length;
      if (dupe) throw new HttpError(409, 'Diese Leistung gibt es schon', 'name_taken');
      const [{ m }] = (await db.select({ m: sql<number>`coalesce(max(${clientServices.sort}), 0)::int` }).from(clientServices).where(eq(clientServices.clientId, id))) as [{ m: number }];
      const [s] = await db.insert(clientServices).values({ clientId: id, name: body.name, sort: m + 1 }).returning();
      return reply.code(201).send(s);
    });

    app.patch('/clients/:id/services/:sid', chef, async (req) => {
      const p = z.object({ id: uuid, sid: uuid }).parse(req.params);
      const body = z.object({ name: nameSchema, active: z.boolean(), sort: z.number().int().min(0).max(1000) }).partial().parse(req.body);
      if (!Object.keys(body).length) throw new HttpError(400, 'Keine Änderung angegeben');
      const [s] = await db.update(clientServices).set(body).where(and(eq(clientServices.id, p.sid), eq(clientServices.clientId, p.id))).returning();
      if (!s) throw new HttpError(404, 'Leistung nicht gefunden');
      return s;
    });

    app.delete('/clients/:id/services/:sid', chef, async (req) => {
      const p = z.object({ id: uuid, sid: uuid }).parse(req.params);
      const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(timeEntries).where(eq(timeEntries.serviceId, p.sid))) as [{ n: number }];
      if (n > 0) throw new HttpError(409, `Zu dieser Leistung gibt es ${n} gebuchte Zeiten – sie kann nur archiviert werden.`, 'conflict');
      const gone = await db.delete(clientServices).where(and(eq(clientServices.id, p.sid), eq(clientServices.clientId, p.id))).returning({ id: clientServices.id });
      if (!gone.length) throw new HttpError(404, 'Leistung nicht gefunden');
      return { ok: true };
    });

    /** Wer außer dem Betreuer auf den Mandanten zugreifen darf */
    app.get('/clients/:id/access', chef, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const [c] = await db.select({ ownerId: clients.ownerId }).from(clients).where(eq(clients.id, id));
      if (!c) throw new HttpError(404, 'Mandant nicht gefunden');
      return { ownerId: c.ownerId, userIds: (await db.select({ u: clientAccess.userId }).from(clientAccess).where(eq(clientAccess.clientId, id))).map((r) => r.u) };
    });

    app.put('/clients/:id/access', chef, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { userIds } = z.object({ userIds: z.array(uuid).max(500) }).parse(req.body);
      const [c] = await db.select({ id: clients.id }).from(clients).where(eq(clients.id, id));
      if (!c) throw new HttpError(404, 'Mandant nicht gefunden');
      const ids = [...new Set(userIds)];
      if (ids.length && (await db.select({ id: users.id }).from(users).where(inArray(users.id, ids))).length !== ids.length) throw new HttpError(400, 'Unbekannter Benutzer in der Liste', 'validation');
      await db.transaction(async (tx) => {
        await tx.delete(clientAccess).where(eq(clientAccess.clientId, id));
        if (ids.length) await tx.insert(clientAccess).values(ids.map((userId) => ({ clientId: id, userId })));
      });
      return { userIds: ids };
    });

    /**
     * Zugriffe in einem Rutsch setzen (auch per API-Schlüssel): je Zeile `Mandantennummer;Name oder E-Mail` – mehrere Personen mit `|` trennen.
     * `mode` „add“ ergänzt, „replace“ ersetzt die Freigaben der genannten Mandanten. Mit `dryRun` wird nur geprüft.
     */
    app.post('/clients/access/bulk', chef, async (req) => {
      const b = z.object({ text: z.string().max(2_000_000), mode: z.enum(['add', 'replace']).default('add'), dryRun: z.boolean().default(false) }).parse(req.body);
      const resolve = await userResolver(db);
      const byNumber = new Map((await db.select({ id: clients.id, number: clients.number }).from(clients)).filter((c) => c.number).map((c) => [c.number!, c.id]));
      const want = new Map<string, Set<string>>(); const unknownClients = new Set<string>(); const unknownUsers = new Set<string>();
      for (const raw of b.text.split(/\r?\n/)) {
        const m = raw.trim().match(/^([^;\t,]+)[;\t,]\s*(.+)$/);
        const number = m?.[1]?.trim().replace(/^"|"$/g, ''); if (!number || /^(mandant|nummer|nr)/i.test(number)) continue;
        const clientId = byNumber.get(number); if (!clientId) { unknownClients.add(number); continue; }
        for (const who of m![2]!.split(/[|;\t]/).map((x) => x.trim().replace(/^"|"$/g, '')).filter(Boolean)) {
          const uid = resolve(who); if (!uid) { unknownUsers.add(who); continue; }
          (want.get(clientId) ?? want.set(clientId, new Set()).get(clientId)!).add(uid);
        }
      }
      let grants = 0;
      for (const set of want.values()) grants += set.size;
      if (!b.dryRun) await db.transaction(async (tx) => {
        if (b.mode === 'replace') for (const part of chunked([...want.keys()])) await tx.delete(clientAccess).where(inArray(clientAccess.clientId, part));
        const rows = [...want].flatMap(([clientId, set]) => [...set].map((userId) => ({ clientId, userId })));
        for (const part of chunked(rows, 500)) await tx.insert(clientAccess).values(part).onConflictDoNothing();
      });
      return { dryRun: b.dryRun, clients: want.size, grants, unknownClients: [...unknownClients].slice(0, 50), unknownClientCount: unknownClients.size, unknownUsers: [...unknownUsers].slice(0, 50) };
    });

    /** Testdaten: erfundene Mandanten mit je 5 Standard-Leistungen (zum Ausprobieren der Zeiterfassung) */
    app.post('/clients/demo', chef, async (req) => {
      const { count } = z.object({ count: z.number().int().min(1).max(2000).default(800) }).parse(req.body ?? {});
      return db.transaction(async (tx) => {
        const have = new Set((await tx.select({ number: clients.number }).from(clients)).map((c) => c.number));
        /* jeder Testmandant gehört einem (aktiven) Kollegen – reihum verteilt, damit „Meine Mandanten“ sich testen lässt */
        const staff = (await tx.select({ id: users.id }).from(users).where(and(eq(users.active, true), eq(users.archived, false))).orderBy(asc(users.name))).map((u) => u.id);
        const rows: { kind: string; number: string; name: string; source: string; ownerId: string | null; street: string; zip: string; city: string; country: string; email: string; phone: string }[] = [];
        for (let i = 0, nr = 10001; rows.length < count; i++, nr++) {
          while (have.has(String(nr))) nr++;
          rows.push({ ...demoContact(i, demoName(i)), kind: 'client', number: String(nr), name: demoName(i), source: 'demo', ownerId: staff.length ? staff[(i * 7 + (i >> 2) + (i % 3)) % staff.length]! : null });
        }
        let created = 0;
        for (let k = 0; k < rows.length; k += 200) {
          const chunk = rows.slice(k, k + 200);
          const ins = await tx.insert(clients).values(chunk).returning({ id: clients.id });
          await tx.insert(clientServices).values(ins.flatMap((c) => DEFAULT_SERVICES.map((name, i) => ({ clientId: c.id, name, sort: i }))));
          created += ins.length;
        }
        return { created };
      });
    });

    /** Testmandanten entfernen: ohne Buchungen gelöscht, mit Buchungen archiviert */
    app.delete('/clients/demo', chef, async () =>
      db.transaction(async (tx) => {
        const demo = (await tx.select({ id: clients.id }).from(clients).where(eq(clients.source, 'demo'))).map((c) => c.id);
        if (!demo.length) return { deleted: 0, archived: 0 };
        const used = new Set((await tx.select({ id: timeEntries.clientId }).from(timeEntries).where(inArray(timeEntries.clientId, demo))).map((r) => r.id));
        for (const id of await clientsWithInvoices(tx as unknown as Db)) used.add(id);
        const gone = demo.filter((id) => !used.has(id));
        const keep = demo.filter((id) => used.has(id));
        if (gone.length) await tx.delete(clients).where(inArray(clients.id, gone));
        if (keep.length) await tx.update(clients).set({ active: false }).where(inArray(clients.id, keep));
        return { deleted: gone.length, archived: keep.length };
      }),
    );
  };
}
