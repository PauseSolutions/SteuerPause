import { and, desc, eq, gte, isNotNull, lt } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { customers, projects, timeEntries, users } from '../db/schema.js';
import { isPrivileged, requireRole, type AuthUser } from '../lib/auth.js';
import { localDate } from '../lib/dates.js';
import { HttpError, uuid } from '../lib/http.js';
import { resolveRate } from '../lib/services.js';
import { assertUnlocked, getSettings, isLocked } from '../lib/settings.js';

const creator = alias(users, 'creator');
const editor = alias(users, 'editor');

const entryCols = {
  id: timeEntries.id,
  userId: timeEntries.userId,
  userName: users.name,
  projectId: timeEntries.projectId,
  projectName: projects.name,
  customerId: customers.id,
  customerName: customers.name,
  description: timeEntries.description,
  startedAt: timeEntries.startedAt,
  endedAt: timeEntries.endedAt,
  breakMinutes: timeEntries.breakMinutes,
  rateCents: timeEntries.rateCents,
  createdAt: timeEntries.createdAt,
  createdByName: creator.name,
  updatedAt: timeEntries.updatedAt,
  updatedByName: editor.name,
};

const MAX_HOURS = 24;

/** Beginn/Ende + Pause: Ende nach Beginn, max. 24 h, Pause kürzer als die Dauer */
const timing = z
  .object({ startedAt: z.coerce.date(), endedAt: z.coerce.date(), breakMinutes: z.number().int().min(0).max(1440).default(0) })
  .refine((v) => v.endedAt > v.startedAt, { message: 'Ende muss nach dem Beginn liegen', path: ['endedAt'] })
  .refine((v) => (v.endedAt.getTime() - v.startedAt.getTime()) / 3_600_000 <= MAX_HOURS, { message: `Maximal ${MAX_HOURS} Stunden pro Eintrag`, path: ['endedAt'] })
  .refine((v) => v.breakMinutes * 60_000 < v.endedAt.getTime() - v.startedAt.getTime(), { message: 'Die Pause muss kürzer als die Dauer sein', path: ['breakMinutes'] });

export function timeRoutes(db: Db) {
  const base = () =>
    db
      .select(entryCols)
      .from(timeEntries)
      .innerJoin(projects, eq(projects.id, timeEntries.projectId))
      .innerJoin(customers, eq(customers.id, projects.customerId))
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

  async function checkProject(projectId: string, userId: string) {
    const r = await resolveRate(db, projectId, userId);
    if (!r.active) throw new HttpError(400, 'Projekt oder Kunde ist archiviert');
    return r;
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

    app.post('/time/entries', async (req, reply) => {
      const body = z
        .object({ projectId: uuid, description: z.string().max(1000).default(''), userId: uuid.optional() })
        .and(timing)
        .parse(req.body);
      if (body.userId && body.userId !== req.user!.id && req.user!.role !== 'chef')
        throw new HttpError(403, 'Nur der Chef darf für andere Zeit erfassen');
      const uid = body.userId ?? req.user!.id;
      const r = await checkProject(body.projectId, uid);
      await assertUnlocked(db, req.user!, day(body.startedAt));
      const [e] = await db
        .insert(timeEntries)
        .values({
          userId: uid,
          projectId: body.projectId,
          description: body.description,
          startedAt: body.startedAt,
          endedAt: body.endedAt,
          breakMinutes: body.breakMinutes,
          rateCents: r.rateCents,
          createdBy: req.user!.id,
          updatedBy: req.user!.id,
        })
        .returning();
      return reply.code(201).send(e);
    });

    app.patch('/time/entries/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const existing = await load(id, req.user!);
      const body = z
        .object({
          projectId: uuid,
          description: z.string().max(1000),
          startedAt: z.coerce.date(),
          endedAt: z.coerce.date(),
          breakMinutes: z.number().int().min(0).max(1440),
        })
        .partial()
        .parse(req.body);
      const start = body.startedAt ?? existing.startedAt;
      const end = body.endedAt ?? existing.endedAt;
      if (!end) throw new HttpError(400, 'Eintrag ohne Ende kann nicht bearbeitet werden');
      const breakMinutes = body.breakMinutes ?? existing.breakMinutes;
      timing.parse({ startedAt: start, endedAt: end, breakMinutes });
      await assertUnlocked(db, req.user!, day(existing.startedAt), day(start));
      const patch: Partial<typeof timeEntries.$inferInsert> = { ...body, updatedAt: new Date(), updatedBy: req.user!.id };
      if (body.projectId && body.projectId !== existing.projectId) {
        const r = await checkProject(body.projectId, existing.userId);
        patch.rateCents = r.rateCents;
      }
      const [e] = await db.update(timeEntries).set(patch).where(eq(timeEntries.id, id)).returning();
      return e;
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
