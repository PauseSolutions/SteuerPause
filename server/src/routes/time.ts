import { and, desc, eq, gte, isNull, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { customers, projects, services, timeEntries, users } from '../db/schema.js';
import { isPrivileged, requireRole, type AuthUser } from '../lib/auth.js';
import { HttpError, uuid } from '../lib/http.js';
import { resolveRate } from '../lib/services.js';
import { config } from '../config.js';
import { localDate } from '../lib/dates.js';
import { assertUnlocked, getSettings, isLocked } from '../lib/settings.js';

const entryCols = {
  id: timeEntries.id,
  userId: timeEntries.userId,
  userName: users.name,
  projectId: timeEntries.projectId,
  projectName: projects.name,
  customerId: customers.id,
  customerName: customers.name,
  serviceId: timeEntries.serviceId,
  serviceName: services.name,
  description: timeEntries.description,
  startedAt: timeEntries.startedAt,
  endedAt: timeEntries.endedAt,
  billable: timeEntries.billable,
  rateCents: timeEntries.rateCents,
};

const MAX_HOURS = 24;

export function timeRoutes(db: Db) {
  const base = () =>
    db
      .select(entryCols)
      .from(timeEntries)
      .innerJoin(projects, eq(projects.id, timeEntries.projectId))
      .innerJoin(customers, eq(customers.id, projects.customerId))
      .innerJoin(users, eq(users.id, timeEntries.userId))
      .leftJoin(services, eq(services.id, timeEntries.serviceId));
  const day = (d: Date) => localDate(d, config.timezone);

  /** Leistung prüfen: aktiv? Pflicht laut Einstellungen? */
  async function checkService(serviceId: string | null | undefined) {
    const s = await getSettings(db);
    if (!serviceId) {
      if (s.serviceRequired) throw new HttpError(400, 'Bitte eine Leistung wählen');
      return null;
    }
    const [svc] = await db.select().from(services).where(eq(services.id, serviceId));
    if (!svc || !svc.active) throw new HttpError(400, 'Leistung nicht gefunden oder archiviert');
    return svc.id;
  }

  /** Eigene Einträge – oder (Leitung) die eines anderen Benutzers */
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

  const timing = z
    .object({ startedAt: z.coerce.date(), endedAt: z.coerce.date() })
    .refine((v) => v.endedAt > v.startedAt, 'Ende muss nach dem Beginn liegen')
    .refine((v) => (v.endedAt.getTime() - v.startedAt.getTime()) / 3_600_000 <= MAX_HOURS, `Maximal ${MAX_HOURS} Stunden pro Eintrag`);

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    app.get('/time/entries', async (req) => {
      const q = z
        .object({ from: z.coerce.date(), to: z.coerce.date(), userId: uuid.optional() })
        .parse(req.query);
      const uid = targetUser(req.user!, q.userId);
      const [rows, st] = await Promise.all([
        base()
          .where(and(eq(timeEntries.userId, uid), gte(timeEntries.startedAt, q.from), lt(timeEntries.startedAt, q.to)))
          .orderBy(desc(timeEntries.startedAt)),
        getSettings(db),
      ]);
      return rows.map((e) => ({ ...e, locked: isLocked(st, req.user!, day(e.startedAt)) }));
    });

    app.get('/time/running', async (req) => {
      const [e] = await base().where(and(eq(timeEntries.userId, req.user!.id), isNull(timeEntries.endedAt)));
      return e ?? null;
    });

    app.post('/time/start', async (req, reply) => {
      const body = z.object({ projectId: uuid, serviceId: uuid.nullish(), description: z.string().default('') }).parse(req.body);
      const r = await checkProject(body.projectId, req.user!.id);
      const serviceId = await checkService(body.serviceId);
      await assertUnlocked(db, req.user!, day(new Date()));
      try {
        const [e] = await db
          .insert(timeEntries)
          .values({
            userId: req.user!.id,
            projectId: body.projectId,
            serviceId,
            description: body.description,
            startedAt: new Date(),
            billable: r.billable,
            rateCents: r.rateCents,
          })
          .returning();
        return reply.code(201).send(e);
      } catch {
        throw new HttpError(409, 'Es läuft bereits ein Timer');
      }
    });

    app.post('/time/stop', async (req) => {
      const now = new Date();
      const [running] = await db
        .select()
        .from(timeEntries)
        .where(and(eq(timeEntries.userId, req.user!.id), isNull(timeEntries.endedAt)));
      if (!running) throw new HttpError(404, 'Es läuft kein Timer');
      const hours = (now.getTime() - running.startedAt.getTime()) / 3_600_000;
      if (hours > MAX_HOURS)
        throw new HttpError(400, `Der Timer läuft seit über ${MAX_HOURS} Stunden – bitte Eintrag manuell korrigieren`);
      const [e] = await db
        .update(timeEntries)
        .set({ endedAt: now })
        .where(eq(timeEntries.id, running.id))
        .returning();
      return e;
    });

    app.post('/time/entries', async (req, reply) => {
      const body = z
        .object({
          projectId: uuid,
          serviceId: uuid.nullish(),
          description: z.string().default(''),
          billable: z.boolean().optional(),
          userId: uuid.optional(),
        })
        .and(timing)
        .parse(req.body);
      if (body.userId && body.userId !== req.user!.id && req.user!.role !== 'chef')
        throw new HttpError(403, 'Nur Admins dürfen für andere Zeit erfassen');
      const uid = body.userId ?? req.user!.id;
      const r = await checkProject(body.projectId, uid);
      const serviceId = await checkService(body.serviceId);
      await assertUnlocked(db, req.user!, day(body.startedAt));
      const [e] = await db
        .insert(timeEntries)
        .values({
          userId: uid,
          projectId: body.projectId,
          serviceId,
          description: body.description,
          startedAt: body.startedAt,
          endedAt: body.endedAt,
          billable: (body.billable ?? true) && r.billable,
          rateCents: r.rateCents,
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
          serviceId: uuid.nullable(),
          description: z.string(),
          billable: z.boolean(),
          startedAt: z.coerce.date(),
          endedAt: z.coerce.date().nullable(),
        })
        .partial()
        .parse(req.body);
      const start = body.startedAt ?? existing.startedAt;
      const end = body.endedAt === undefined ? existing.endedAt : body.endedAt;
      if (end) timing.parse({ startedAt: start, endedAt: end });
      await assertUnlocked(db, req.user!, day(existing.startedAt), day(start));
      const patch: Partial<typeof timeEntries.$inferInsert> = { ...body };
      if (body.serviceId !== undefined) patch.serviceId = await checkService(body.serviceId);
      if (body.projectId && body.projectId !== existing.projectId) {
        const r = await checkProject(body.projectId, existing.userId);
        patch.rateCents = r.rateCents;
        if (body.billable === undefined) patch.billable = r.billable;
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
