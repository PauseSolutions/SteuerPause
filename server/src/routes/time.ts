import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, like, lt, lte, ne, notInArray, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { clients, clientServices, timeEntries, users } from '../db/schema.js';
import { assertClientAccess } from '../lib/clientAccess.js';
import { isPrivileged, requireRole, type AuthUser } from '../lib/auth.js';
import { localDate } from '../lib/dates.js';
import { blockingMessage, dayIssues, spansOnDays } from '../lib/compliance.js';
import { HttpError, uuid } from '../lib/http.js';
import { assertUnlocked, getSettings, isLocked } from '../lib/settings.js';
import { buildSheet, monthOf, renderAttendancePdf } from '../lib/attendanceSheet.js';
import { appBase } from '../lib/mail.js';

const creator = alias(users, 'creator');
const editor = alias(users, 'editor');

const entryCols = {
  id: timeEntries.id,
  userId: timeEntries.userId,
  userName: users.name,
  clientId: timeEntries.clientId,
  clientName: clients.name,
  clientNumber: clients.number,
  clientKind: clients.kind,
  serviceId: timeEntries.serviceId,
  serviceName: clientServices.name,
  serviceExtra: clientServices.extra,
  description: timeEntries.description,
  startedAt: timeEntries.startedAt,
  endedAt: timeEntries.endedAt,
  createdAt: timeEntries.createdAt,
  createdByName: creator.name,
  updatedAt: timeEntries.updatedAt,
  updatedByName: editor.name,
  externalId: timeEntries.externalId,
  blockId: timeEntries.blockId,
  aboutUserId: timeEntries.aboutUserId,
};

const MAX_HOURS = 24;

/** Beginn/Ende: Ende nach Beginn, max. 24 h */
const timing = z
  .object({ startedAt: z.coerce.date(), endedAt: z.coerce.date() })
  .refine((v) => v.endedAt > v.startedAt, { message: 'Ende muss nach dem Beginn liegen', path: ['endedAt'] })
  .refine((v) => (v.endedAt.getTime() - v.startedAt.getTime()) / 3_600_000 <= MAX_HOURS, { message: `Maximal ${MAX_HOURS} Stunden pro Eintrag`, path: ['endedAt'] });

/**
 * Pausen: entweder mehrere (`breaks`) oder – wie bisher – eine (`breakAt` + `breakMinutes`).
 * Aus Beginn/Ende und n Pausen entstehen n + 1 Einträge.
 */
const pause = z.object({
  breakAt: z.coerce.date().optional(),
  breakMinutes: z.number().int().min(0).max(600).default(0),
  breaks: z.array(z.object({ at: z.coerce.date(), minutes: z.number().int().min(1).max(600) })).max(6).optional(),
});

/** Teilt [start, end] um die Pausen; liefert mindestens eine Zeitspanne */
function splitAroundBreak(start: Date, end: Date, p: z.infer<typeof pause>): { startedAt: Date; endedAt: Date }[] {
  const list = p.breaks ?? (p.breakMinutes ? [{ at: p.breakAt as Date, minutes: p.breakMinutes }] : []);
  if (list.length === 0) return [{ startedAt: start, endedAt: end }];
  const sorted = [...list].sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  const parts: { startedAt: Date; endedAt: Date }[] = [];
  let from = start;
  for (const [i, br] of sorted.entries()) {
    if (!br.at) throw new HttpError(400, 'Bitte angeben, wann die Pause beginnt', 'invalid_break');
    const label = sorted.length > 1 ? `Die ${i + 1}. Pause` : 'Die Pause';
    const brEnd = new Date(br.at.getTime() + br.minutes * 60_000);
    if (br.at <= from) throw new HttpError(400, `${label} muss nach dem Beginn bzw. der vorherigen Pause starten`, 'invalid_break');
    if (brEnd >= end) throw new HttpError(400, `${label} muss vor dem Ende enden`, 'invalid_break');
    parts.push({ startedAt: from, endedAt: br.at });
    from = brEnd;
  }
  parts.push({ startedAt: from, endedAt: end });
  return parts;
}

export function timeRoutes(db: Db) {
  const base = () =>
    db
      .select(entryCols)
      .from(timeEntries)
      .leftJoin(clients, eq(clients.id, timeEntries.clientId))
      .leftJoin(clientServices, eq(clientServices.id, timeEntries.serviceId))
      .innerJoin(users, eq(users.id, timeEntries.userId))
      .leftJoin(creator, eq(creator.id, timeEntries.createdBy))
      .leftJoin(editor, eq(editor.id, timeEntries.updatedBy));
  const day = (d: Date) => localDate(d, config.timezone);

  /** Eigene Einträge – oder (Chef) die eines anderen Benutzers */
  const targetUser = (actor: AuthUser, userId?: string) => {
    if (!userId || userId === actor.id) return actor.id;
    if (!isPrivileged(actor)) throw new HttpError(403, 'Keine Berechtigung');
    return userId;
  };

  async function load(id: string, actor: AuthUser) {
    const [e] = await db.select().from(timeEntries).where(eq(timeEntries.id, id));
    if (!e) throw new HttpError(404, 'Eintrag nicht gefunden');
    if (e.userId !== actor.id && actor.role !== 'chef') throw new HttpError(403, 'Keine Berechtigung');
    return e;
  }

  /**
   * Keine Doppelbuchung: Pro Person dürfen sich Zeiten nicht überschneiden (Anschließen ist erlaubt).
   * `ignoreId` = der Eintrag, der gerade geändert wird.
   */
  async function assertNoOverlap(userId: string, spans: { startedAt: Date; endedAt: Date }[], ignoreId?: string | string[]) {
    const ignore = ignoreId === undefined ? [] : Array.isArray(ignoreId) ? ignoreId : [ignoreId];
    const fmt = (d: Date) => new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d);
    for (const sp of spans) {
      const [clash] = await db
        .select({ startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt })
        .from(timeEntries)
        .where(
          and(
            eq(timeEntries.userId, userId),
            isNotNull(timeEntries.endedAt),
            lt(timeEntries.startedAt, sp.endedAt),
            gt(timeEntries.endedAt, sp.startedAt),
            ignore.length ? notInArray(timeEntries.id, ignore) : undefined,
          ),
        )
        .limit(1);
      if (clash) throw new HttpError(409, `Überschneidung: In diesem Zeitraum gibt es schon eine Zeit (${fmt(clash.startedAt)} – ${fmt(clash.endedAt!)}). Zeiten dürfen nicht doppelt gebucht werden.`, 'time_overlap');
    }
  }

  /**
   * Pausenpflicht (ArbZG): Ein Block von mehr als 6 Stunden ohne Pause wird nicht gespeichert (Fehler).
   * Weitere Verstöße (Pause zu kurz, mehr als 10 h) werden als Hinweis zurückgegeben und dem Chef angezeigt.
   */
  async function checkBreaks(userId: string, parts: { startedAt: Date; endedAt: Date }[], ignoreId?: string | string[]) {
    const spans = await spansOnDays(db, userId, parts.map((p) => ({ start: p.startedAt, end: p.endedAt })), ignoreId);
    const msg = blockingMessage(spans);
    if (msg) throw new HttpError(422, msg, 'break_required');
    return spans;
  }
  const warningsFor = (spans: Parameters<typeof dayIssues>[0]) => dayIssues(spans).map((i) => i.message);

  /** „Zeit auf Mitarbeiter“: nur Chefs; die Person muss existieren und aktiv sein */
  async function checkAbout(actor: AuthUser, ids: (string | null | undefined)[]) {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return;
    if (actor.role !== 'chef') throw new HttpError(403, 'Nur der Chef darf Zeit auf einen Mitarbeiter buchen');
    const found = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, list), eq(users.archived, false)));
    if (found.length !== list.length) throw new HttpError(400, 'Mitarbeiter nicht gefunden', 'validation');
  }

  /** Mandant (bzw. „Intern“) und Leistung (bzw. Kategorie) müssen existieren, die Leistung gehört zum Mandanten, beides ist aktiv (außer unverändert beim Bearbeiten) */
  async function checkTarget(actor: AuthUser, clientId: string, serviceId: string, current?: { clientId: string | null; serviceId: string | null }) {
    const [row] = await db
      .select({ clientActive: clients.active, serviceActive: clientServices.active, serviceClient: clientServices.clientId })
      .from(clients)
      .leftJoin(clientServices, eq(clientServices.id, serviceId))
      .where(eq(clients.id, clientId));
    if (!row) throw new HttpError(404, 'Mandant nicht gefunden');
    if (current?.clientId !== clientId) await assertClientAccess(db, actor, clientId); // bestehende Einträge dürfen ihren Mandanten behalten
    if (row.serviceClient !== clientId) throw new HttpError(400, 'Diese Leistung gehört nicht zum gewählten Mandanten', 'validation');
    const unchanged = current?.clientId === clientId && current?.serviceId === serviceId;
    if (!unchanged && (!row.clientActive || !row.serviceActive)) throw new HttpError(400, 'Mandant oder Leistung ist archiviert', 'client_archived');
  }

  /** Eine Tätigkeit innerhalb der Arbeitszeit: Mandant + Leistung + Dauer + Beschreibung */
  const activitySchema = z.object({ clientId: uuid, serviceId: uuid, aboutUserId: uuid.nullable().optional(), minutes: z.number().int().min(1).max(24 * 60).optional(), description: z.string().max(1000).default('') });

  /**
   * Verteilt die Tätigkeiten nacheinander auf die Arbeitsabschnitte (Zeit ohne Pausen). Alle außer der letzten brauchen `minutes`,
   * die letzte bekommt den Rest. Ein Abschnitt wird an den Tätigkeitsgrenzen geteilt – es entsteht je Teil ein Eintrag.
   */
  function allocate(parts: { startedAt: Date; endedAt: Date }[], acts: z.infer<typeof activitySchema>[]) {
    if (acts.length === 1) return parts.map((p) => ({ ...p, act: acts[0]! }));
    const net = parts.reduce((s, p) => s + (p.endedAt.getTime() - p.startedAt.getTime()), 0);
    const wanted = acts.map((a, i) => (a.minutes ? a.minutes * 60_000 : i === acts.length - 1 ? undefined : 0));
    if (wanted.slice(0, -1).some((m) => !m)) throw new HttpError(400, 'Bitte bei jeder Tätigkeit außer der letzten die Dauer angeben', 'validation');
    const given = (wanted.slice(0, -1) as number[]).reduce((s, m) => s + m, 0);
    const last = wanted[wanted.length - 1] ?? net - given;
    wanted[wanted.length - 1] = last;
    if (last <= 0 || (wanted as number[]).reduce((s, m) => s + m, 0) !== net)
      throw new HttpError(422, `Die Tätigkeiten ergeben ${Math.round(((wanted as number[]).reduce((s, m) => s + m, 0)) / 60_000)} Min., die Arbeitszeit ist aber ${Math.round(net / 60_000)} Min. lang.`, 'allocation_mismatch');
    const out: { startedAt: Date; endedAt: Date; act: z.infer<typeof activitySchema> }[] = [];
    let ai = 0, left = wanted[0] as number;
    for (const p of parts) {
      let from = p.startedAt.getTime();
      const end = p.endedAt.getTime();
      while (from < end) {
        const take = Math.min(left, end - from);
        out.push({ startedAt: new Date(from), endedAt: new Date(from + take), act: acts[ai]! });
        from += take; left -= take;
        if (left === 0 && ai < acts.length - 1) { ai++; left = wanted[ai] as number; }
      }
    }
    return out;
  }

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    /** Anwesenheitsliste eines Monats als PDF: eigene Liste; Chefs auch für einzelne Mitarbeiter oder alle (eine Seite je Person) */
    app.get('/time/export/attendance', async (req, reply) => {
      const q = z.object({ month: z.string().refine(monthOf, 'Monat als JJJJ-MM'), userId: z.union([uuid, z.literal('all')]).optional(), source: z.enum(['start', 'zeit']).default('start') }).parse(req.query);
      const me = req.user!;
      let ids: string[];
      if (q.userId === 'all') {
        if (me.role !== 'chef') throw new HttpError(403, 'Keine Berechtigung');
        const last = `${q.month}-31`;
        ids = (await db.select({ id: users.id }).from(users).where(and(eq(users.archived, false), eq(users.active, true), lte(users.employmentStart, last), or(isNull(users.employmentEnd), gte(users.employmentEnd, `${q.month}-01`)))).orderBy(users.name)).map((r) => r.id);
        if (!ids.length) throw new HttpError(404, 'In diesem Monat war niemand angestellt');
      } else ids = [targetUser(me, q.userId)];
      const sheets = [];
      for (const id of ids) sheets.push(await buildSheet(db, id, q.month));
      const base = (await appBase(db, `${req.protocol}://${req.headers.host ?? 'localhost'}`)) ?? '';
      const pdf = await renderAttendancePdf(sheets, { createdAt: new Date(), url: `${base}/${q.source}` });
      const who = sheets.length > 1 ? 'Alle' : sheets[0]!.userName.replace(/[^\p{L}\p{N}]+/gu, '_');
      return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="Anwesenheitsliste_${q.month}_${who}.pdf"`).send(pdf);
    });
    app.get('/time/entries', async (req) => {
      const q = z.object({ from: z.coerce.date(), to: z.coerce.date(), userId: uuid.optional() }).parse(req.query);
      const uid = targetUser(req.user!, q.userId);
      const [rows, st] = await Promise.all([
        base()
          // (Altbestand aus der früheren Timer-Funktion ohne Ende wird nicht mehr angezeigt/gezählt)
          .where(and(eq(timeEntries.userId, uid), isNotNull(timeEntries.endedAt), gte(timeEntries.startedAt, q.from), lt(timeEntries.startedAt, q.to)))
          .orderBy(desc(timeEntries.startedAt)),
        getSettings(db),
      ]);
      return rows.map((e) => ({ ...e, locked: isLocked(st, req.user!, day(e.startedAt)) }));
    });

    /**
     * Abgleich einer Fremdquelle (z. B. Clockodo über n8n): Das Fenster [from, to) wird gespiegelt.
     * Einträge der Quelle werden angelegt oder aktualisiert (Schlüssel: `externalId`, wiederholbar ohne Doppelte);
     * Einträge der Quelle im Fenster, die in der Liste fehlen, werden gelöscht. Gesperrte Tage bleiben unangetastet.
     * Pausen- und Überschneidungsregeln werden hier nicht erzwungen (es sind erfasste Ist-Zeiten) – die Kontrolle zeigt Verstöße.
     */
    app.post('/time/sync', { preHandler: requireRole('chef') }, async (req) => {
      const body = z
        .object({
          source: z.string().regex(/^[a-z0-9_-]{1,30}$/, 'Quelle: Kleinbuchstaben, Ziffern, - und _').default('clockodo'),
          from: z.coerce.date(),
          to: z.coerce.date(),
          entries: z
            .array(z.object({ externalId: z.string().trim().min(1).max(100), email: z.string().email().transform((s) => s.toLowerCase()), startedAt: z.coerce.date(), endedAt: z.coerce.date(), description: z.string().max(1000).default('') }))
            .max(5000),
          /** Sicherung: eine leere Liste löscht nur dann alle Einträge im Fenster, wenn das ausdrücklich bestätigt wird */
          confirmEmpty: z.boolean().default(false),
        })
        .parse(req.body);
      if (body.to <= body.from) throw new HttpError(400, 'Das Fenster-Ende muss nach dem Beginn liegen', 'validation');
      const actor = req.user!;
      const st = await getSettings(db);
      const locked = (d: Date) => isLocked(st, actor, day(d));
      const prefix = `${body.source}:`;
      const people = new Map((await db.select({ id: users.id, email: users.email }).from(users)).map((u) => [u.email.toLowerCase(), u.id]));
      const wanted = new Map<string, (typeof body.entries)[number]>();
      for (const e of body.entries) wanted.set(prefix + e.externalId, e);

      return db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(timeEntries)
          .where(and(like(timeEntries.externalId, `${prefix}%`), or(and(gte(timeEntries.startedAt, body.from), lt(timeEntries.startedAt, body.to)), wanted.size ? inArray(timeEntries.externalId, [...wanted.keys()]) : undefined)));
        const byExt = new Map(rows.map((r) => [r.externalId!, r]));
        const inWindow = rows.filter((r) => r.startedAt >= body.from && r.startedAt < body.to);
        if (wanted.size === 0 && inWindow.length > 0 && !body.confirmEmpty)
          throw new HttpError(409, `Die Liste ist leer, im Fenster gibt es aber ${inWindow.length} Einträge dieser Quelle. Zum Löschen bitte confirmEmpty: true senden.`, 'empty_sync');

        const result = { created: 0, updated: 0, unchanged: 0, deleted: 0, skipped: [] as { externalId: string; reason: string }[], unknownUsers: [] as string[] };
        for (const [ext, e] of wanted) {
          const skip = (reason: string) => result.skipped.push({ externalId: e.externalId, reason });
          const userId = people.get(e.email);
          if (!userId) { if (!result.unknownUsers.includes(e.email)) result.unknownUsers.push(e.email); skip('unknown_user'); continue; }
          if (e.endedAt <= e.startedAt || (e.endedAt.getTime() - e.startedAt.getTime()) / 3_600_000 > MAX_HOURS) { skip('invalid_times'); continue; }
          if (e.startedAt < body.from || e.startedAt >= body.to) { skip('outside_window'); continue; }
          const cur = byExt.get(ext);
          if (!cur) {
            if (locked(e.startedAt)) { skip('locked'); continue; }
            await tx.insert(timeEntries).values({ userId, startedAt: e.startedAt, endedAt: e.endedAt, description: e.description, externalId: ext, createdBy: actor.id, updatedBy: actor.id });
            result.created++;
          } else if (cur.userId === userId && cur.startedAt.getTime() === e.startedAt.getTime() && cur.endedAt?.getTime() === e.endedAt.getTime() && cur.description === e.description) {
            result.unchanged++;
          } else if (locked(cur.startedAt) || locked(e.startedAt)) {
            skip('locked');
          } else {
            await tx.update(timeEntries).set({ userId, startedAt: e.startedAt, endedAt: e.endedAt, description: e.description, updatedAt: new Date(), updatedBy: actor.id }).where(eq(timeEntries.id, cur.id));
            result.updated++;
          }
        }
        // In der Quelle gelöscht: Einträge im Fenster, die nicht mehr geliefert werden
        for (const r of inWindow) {
          if (wanted.has(r.externalId!)) continue;
          if (locked(r.startedAt)) { result.skipped.push({ externalId: r.externalId!.slice(prefix.length), reason: 'locked' }); continue; }
          await tx.delete(timeEntries).where(eq(timeEntries.id, r.id));
          result.deleted++;
        }
        return result;
      });
    });

    /**
     * Arbeitszeit erfassen – und gleichzeitig, wofür: Entweder eine Tätigkeit (`clientId`, `serviceId`, `description`)
     * oder mehrere (`activities`: Mandant, Leistung, Dauer in Minuten, Beschreibung), die nacheinander in der Arbeitszeit liegen.
     * Mandant und Leistung sind Pflicht („Intern“ ist ein Mandant mit Kategorien wie Schulung).
     */
    app.post('/time/entries', async (req, reply) => {
      const body = z
        .object({ clientId: uuid.optional(), serviceId: uuid.optional(), aboutUserId: uuid.nullable().optional(), description: z.string().max(1000).default(''), activities: z.array(activitySchema).min(1).max(12).optional(), userId: uuid.optional() })
        .and(timing)
        .and(pause)
        .parse(req.body);
      if (body.userId && body.userId !== req.user!.id && req.user!.role !== 'chef')
        throw new HttpError(403, 'Nur der Chef darf für andere Zeit erfassen');
      const uid = body.userId ?? req.user!.id;
      const acts = body.activities ?? (body.clientId && body.serviceId ? [{ clientId: body.clientId, serviceId: body.serviceId, aboutUserId: body.aboutUserId, description: body.description }] : []);
      await checkAbout(req.user!, acts.map((a) => a.aboutUserId));
      if (!acts.length) throw new HttpError(400, 'Bitte Mandant und Leistung wählen', 'validation');
      for (const a of acts) await checkTarget(req.user!, a.clientId, a.serviceId);
      const parts = splitAroundBreak(body.startedAt, body.endedAt, body);
      const slices = allocate(parts, acts);
      await assertUnlocked(db, req.user!, ...parts.map((p) => day(p.startedAt)));
      await assertNoOverlap(uid, parts);
      const spans = await checkBreaks(uid, parts);
      const blockId = acts.length > 1 ? randomUUID() : null; // mehrere Tätigkeiten = ein gemeinsamer Arbeitsblock
      const created = await db.transaction(async (tx) =>
        tx
          .insert(timeEntries)
          .values(slices.map((p) => ({
            userId: uid, blockId, aboutUserId: p.act.aboutUserId ?? null, clientId: p.act.clientId, serviceId: p.act.serviceId, description: p.act.description, startedAt: p.startedAt, endedAt: p.endedAt,
            createdBy: req.user!.id, updatedBy: req.user!.id,
          })))
          .returning(),
      );
      return reply.code(201).send({ ...created[0]!, parts: created, warnings: warningsFor(spans) });
    });

    app.patch('/time/entries/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const existing = await load(id, req.user!);
      const body = z
        .object({
          clientId: uuid,
          serviceId: uuid,
          aboutUserId: uuid.nullable(),
          description: z.string().max(1000),
          startedAt: z.coerce.date(),
          endedAt: z.coerce.date(),
          activities: z.array(activitySchema).min(2).max(12),
          /** Den ganzen Arbeitsblock (alle Einträge mit derselben blockId) durch die neue Aufteilung ersetzen */
          replaceBlock: z.boolean(),
        })
        .partial()
        .and(pause)
        .parse(req.body);
      const start = body.startedAt ?? existing.startedAt;
      const end = body.endedAt ?? existing.endedAt;
      if (!end) throw new HttpError(400, 'Eintrag ohne Ende kann nicht bearbeitet werden');
      timing.parse({ startedAt: start, endedAt: end });
      const parts = splitAroundBreak(start, end, body);
      await assertUnlocked(db, req.user!, day(existing.startedAt), ...parts.map((p) => day(p.startedAt)));
      const others = body.replaceBlock && existing.blockId
        ? await db.select({ id: timeEntries.id, startedAt: timeEntries.startedAt }).from(timeEntries).where(and(eq(timeEntries.blockId, existing.blockId), eq(timeEntries.userId, existing.userId), ne(timeEntries.id, id)))
        : [];
      if (others.length) await assertUnlocked(db, req.user!, ...others.map((o) => day(o.startedAt)));
      const ignore = [id, ...others.map((o) => o.id)];
      await assertNoOverlap(existing.userId, parts, ignore);
      const spans = await checkBreaks(existing.userId, parts, ignore);

      await checkAbout(req.user!, [body.aboutUserId, ...(body.activities ?? []).map((a) => a.aboutUserId)]);
      if (body.activities) for (const a of body.activities) await checkTarget(req.user!, a.clientId, a.serviceId, existing);
      if (!!body.clientId !== !!body.serviceId) throw new HttpError(400, 'Mandant und Leistung immer zusammen angeben', 'validation');
      if (body.clientId && body.serviceId) await checkTarget(req.user!, body.clientId, body.serviceId, existing);
      const clientId = body.clientId ?? existing.clientId, serviceId = body.serviceId ?? existing.serviceId;
      const description = body.description ?? existing.description;
      const now = new Date();
      if (body.activities) {
        /* mehrere Tätigkeiten im Eintrag: erster Teil bleibt dieser Eintrag, die weiteren werden neu angelegt */
        const slices = allocate(parts, body.activities);
        const blockId = existing.blockId ?? randomUUID();
        return db.transaction(async (tx) => {
          if (others.length) await tx.delete(timeEntries).where(inArray(timeEntries.id, others.map((o) => o.id)));
          const f = slices[0]!;
          const [first] = await tx.update(timeEntries)
            .set({ blockId, aboutUserId: f.act.aboutUserId ?? null, clientId: f.act.clientId, serviceId: f.act.serviceId, description: f.act.description, startedAt: f.startedAt, endedAt: f.endedAt, updatedAt: now, updatedBy: req.user!.id })
            .where(eq(timeEntries.id, id)).returning();
          const more = await tx.insert(timeEntries)
            .values(slices.slice(1).map((p) => ({ userId: existing.userId, blockId, aboutUserId: p.act.aboutUserId ?? null, clientId: p.act.clientId, serviceId: p.act.serviceId, description: p.act.description, startedAt: p.startedAt, endedAt: p.endedAt, createdBy: req.user!.id, updatedBy: req.user!.id })))
            .returning();
          return { ...first!, parts: [first!, ...more], warnings: warningsFor(spans) };
        });
      }
      return db.transaction(async (tx) => {
        if (others.length) await tx.delete(timeEntries).where(inArray(timeEntries.id, others.map((o) => o.id)));
        const blockId = body.replaceBlock ? null : existing.blockId; // Einzeltätigkeit nach „Block ersetzen“: kein Block mehr
        const [first] = await tx
          .update(timeEntries)
          .set({ blockId, ...(body.aboutUserId !== undefined || body.replaceBlock ? { aboutUserId: body.aboutUserId ?? null } : {}), clientId, serviceId, description, startedAt: parts[0]!.startedAt, endedAt: parts[0]!.endedAt, updatedAt: now, updatedBy: req.user!.id })
          .where(eq(timeEntries.id, id))
          .returning();
        // Pausen beim Bearbeiten: der Eintrag wird geteilt, die weiteren Teile werden neu angelegt
        const more = parts.length > 1
          ? await tx
              .insert(timeEntries)
              .values(parts.slice(1).map((pt) => ({
                userId: existing.userId, blockId, aboutUserId: body.aboutUserId !== undefined ? body.aboutUserId : existing.aboutUserId, clientId, serviceId, description, startedAt: pt.startedAt, endedAt: pt.endedAt,
                createdBy: req.user!.id, updatedBy: req.user!.id,
              })))
              .returning()
          : [];
        return { ...first!, parts: [first!, ...more], warnings: warningsFor(spans) };
      });
    });

    app.delete('/time/entries/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const existing = await load(id, req.user!);
      const wholeBlock = z.object({ block: z.enum(['true', 'false']).optional() }).parse(req.query).block === 'true' && !!existing.blockId;
      const rows = wholeBlock
        ? await db.select({ id: timeEntries.id, startedAt: timeEntries.startedAt }).from(timeEntries).where(and(eq(timeEntries.blockId, existing.blockId!), eq(timeEntries.userId, existing.userId)))
        : [{ id, startedAt: existing.startedAt }];
      await assertUnlocked(db, req.user!, ...rows.map((r) => day(r.startedAt)));
      await db.delete(timeEntries).where(inArray(timeEntries.id, rows.map((r) => r.id)));
      return { ok: true, deleted: rows.length };
    });
  };
}
