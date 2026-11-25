import { and, desc, eq, gt, gte, inArray, isNotNull, like, lt, ne, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { projects, timeEntries, users } from '../db/schema.js';
import { isPrivileged, requireRole, type AuthUser } from '../lib/auth.js';
import { localDate } from '../lib/dates.js';
import { blockingMessage, dayIssues, spansOnDays } from '../lib/compliance.js';
import { HttpError, uuid } from '../lib/http.js';
import { assertUnlocked, getSettings, isLocked } from '../lib/settings.js';

const creator = alias(users, 'creator');
const editor = alias(users, 'editor');

const entryCols = {
  id: timeEntries.id,
  userId: timeEntries.userId,
  userName: users.name,
  projectId: timeEntries.projectId,
  projectName: projects.name,
  deletedProjectName: timeEntries.deletedProjectName,
  description: timeEntries.description,
  startedAt: timeEntries.startedAt,
  endedAt: timeEntries.endedAt,
  createdAt: timeEntries.createdAt,
  createdByName: creator.name,
  updatedAt: timeEntries.updatedAt,
  updatedByName: editor.name,
  externalId: timeEntries.externalId,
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
      .leftJoin(projects, eq(projects.id, timeEntries.projectId))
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
  async function assertNoOverlap(userId: string, spans: { startedAt: Date; endedAt: Date }[], ignoreId?: string) {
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
            ignoreId ? ne(timeEntries.id, ignoreId) : undefined,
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
  async function checkBreaks(userId: string, parts: { startedAt: Date; endedAt: Date }[], ignoreId?: string) {
    const spans = await spansOnDays(db, userId, parts.map((p) => ({ start: p.startedAt, end: p.endedAt })), ignoreId);
    const msg = blockingMessage(spans);
    if (msg) throw new HttpError(422, msg, 'break_required');
    return spans;
  }
  const warningsFor = (spans: Parameters<typeof dayIssues>[0]) => dayIssues(spans).map((i) => i.message);

  /** Projekt ist optional (null = „Kein Projekt“); wenn angegeben, muss es existieren und aktiv sein */
  async function checkProject(projectId: string | null | undefined, current?: string | null) {
    if (!projectId) return null;
    const [p] = await db.select({ active: projects.active }).from(projects).where(eq(projects.id, projectId));
    if (!p) throw new HttpError(404, 'Projekt nicht gefunden');
    if (!p.active && projectId !== current) throw new HttpError(400, 'Das Projekt ist archiviert', 'project_archived');
    return projectId;
  }

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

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

    app.post('/time/entries', async (req, reply) => {
      const body = z
        .object({ projectId: uuid.nullish(), description: z.string().max(1000).default(''), userId: uuid.optional() })
        .and(timing)
        .and(pause)
        .parse(req.body);
      if (body.userId && body.userId !== req.user!.id && req.user!.role !== 'chef')
        throw new HttpError(403, 'Nur der Chef darf für andere Zeit erfassen');
      const uid = body.userId ?? req.user!.id;
      const projectId = await checkProject(body.projectId);
      const parts = splitAroundBreak(body.startedAt, body.endedAt, body);
      await assertUnlocked(db, req.user!, ...parts.map((p) => day(p.startedAt)));
      await assertNoOverlap(uid, parts);
      const spans = await checkBreaks(uid, parts);
      const created = await db.transaction(async (tx) =>
        tx
          .insert(timeEntries)
          .values(parts.map((p) => ({
            userId: uid, projectId, description: body.description, startedAt: p.startedAt, endedAt: p.endedAt,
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
          projectId: uuid.nullable(),
          description: z.string().max(1000),
          startedAt: z.coerce.date(),
          endedAt: z.coerce.date(),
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
      await assertNoOverlap(existing.userId, parts, id);
      const spans = await checkBreaks(existing.userId, parts, id);

      const projectId = body.projectId === undefined ? existing.projectId : await checkProject(body.projectId, existing.projectId);
      const description = body.description ?? existing.description;
      const now = new Date();
      return db.transaction(async (tx) => {
        const [first] = await tx
          .update(timeEntries)
          .set({ projectId, ...(body.projectId !== undefined ? { deletedProjectName: null } : {}), description, startedAt: parts[0]!.startedAt, endedAt: parts[0]!.endedAt, updatedAt: now, updatedBy: req.user!.id })
          .where(eq(timeEntries.id, id))
          .returning();
        // Pausen beim Bearbeiten: der Eintrag wird geteilt, die weiteren Teile werden neu angelegt
        const more = parts.length > 1
          ? await tx
              .insert(timeEntries)
              .values(parts.slice(1).map((pt) => ({
                userId: existing.userId, projectId, description, startedAt: pt.startedAt, endedAt: pt.endedAt,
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
      await assertUnlocked(db, req.user!, day(existing.startedAt));
      await db.delete(timeEntries).where(eq(timeEntries.id, id));
      return { ok: true };
    });
  };
}
