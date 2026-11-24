import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { customers, projects, projectUserRates, timeEntries } from '../db/schema.js';
import { isPrivileged, requireRole } from '../lib/auth.js';
import { uuid } from '../lib/http.js';

const cents = z.number().int().min(0).max(10_000_000);

export function projectRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    // Kunden
    app.get('/customers', async () => db.select().from(customers).orderBy(customers.name));

    app.post('/customers', { preHandler: requireRole('chef') }, async (req, reply) => {
      const body = z
        .object({ name: z.string().min(1), number: z.string().nullish(), hourlyRateCents: cents.default(0), note: z.string().nullish() })
        .parse(req.body);
      const [c] = await db.insert(customers).values(body).returning();
      return reply.code(201).send(c);
    });

    app.patch('/customers/:id', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z
        .object({
          name: z.string().min(1),
          number: z.string().nullable(),
          hourlyRateCents: cents,
          note: z.string().nullable(),
          active: z.boolean(),
        })
        .partial()
        .parse(req.body);
      const [c] = await db.update(customers).set(body).where(eq(customers.id, id)).returning();
      return c;
    });

    // Projekte
    app.get('/projects', async (req) => {
      const rows = await db
        .select({
          id: projects.id,
          name: projects.name,
          customerId: projects.customerId,
          customerName: customers.name,
          hourlyRateCents: projects.hourlyRateCents,
          customerRateCents: customers.hourlyRateCents,
          billable: projects.billable,
          active: projects.active,
        })
        .from(projects)
        .innerJoin(customers, eq(customers.id, projects.customerId))
        .orderBy(customers.name, projects.name);
      return isPrivileged(req.user!)
        ? rows
        : rows.map(({ hourlyRateCents: _a, customerRateCents: _b, ...r }) => r); // Sätze nur für Leitung sichtbar
    });

    app.post('/projects', { preHandler: requireRole('chef') }, async (req, reply) => {
      const body = z
        .object({
          customerId: uuid,
          name: z.string().min(1),
          hourlyRateCents: cents.nullish(),
          billable: z.boolean().default(true),
        })
        .parse(req.body);
      const [p] = await db.insert(projects).values(body).returning();
      return reply.code(201).send(p);
    });

    app.patch('/projects/:id', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z
        .object({
          name: z.string().min(1),
          customerId: uuid,
          hourlyRateCents: cents.nullable(),
          billable: z.boolean(),
          active: z.boolean(),
        })
        .partial()
        .parse(req.body);
      const [p] = await db.update(projects).set(body).where(eq(projects.id, id)).returning();
      return p;
    });

    // Mitarbeiter-Sätze je Projekt
    app.get('/projects/:id/rates', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      return db.select().from(projectUserRates).where(eq(projectUserRates.projectId, id));
    });

    app.put('/projects/:id/rates/:userId', { preHandler: requireRole('chef') }, async (req) => {
      const { id, userId } = z.object({ id: uuid, userId: uuid }).parse(req.params);
      const { rateCents } = z.object({ rateCents: cents }).parse(req.body);
      const [r] = await db
        .insert(projectUserRates)
        .values({ projectId: id, userId, rateCents })
        .onConflictDoUpdate({ target: [projectUserRates.projectId, projectUserRates.userId], set: { rateCents } })
        .returning();
      return r;
    });

    app.delete('/projects/:id/rates/:userId', { preHandler: requireRole('chef') }, async (req) => {
      const { id, userId } = z.object({ id: uuid, userId: uuid }).parse(req.params);
      await db.delete(projectUserRates).where(and(eq(projectUserRates.projectId, id), eq(projectUserRates.userId, userId)));
      return { ok: true };
    });

    // Bereits gebuchte Einträge behalten ihren Satz-Snapshot; mit diesem Endpunkt
    // kann die Leitung offene (noch nicht abgerechnete) Einträge neu bewerten.
    app.post('/projects/:id/recalculate', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { from, to } = z.object({ from: z.coerce.date(), to: z.coerce.date() }).parse(req.body);
      const entries = await db.select().from(timeEntries).where(eq(timeEntries.projectId, id));
      const { resolveRate } = await import('../lib/services.js');
      const { getSettings, isLocked } = await import('../lib/settings.js');
      const { localDate } = await import('../lib/dates.js');
      const { config } = await import('../config.js');
      const st = await getSettings(db);
      let changed = 0;
      for (const e of entries) {
        if (e.startedAt < from || e.startedAt > to) continue;
        if (isLocked(st, { role: 'ma' }, localDate(e.startedAt, config.timezone))) continue; // abgerechnet/gesperrt
        const r = await resolveRate(db, id, e.userId);
        await db.update(timeEntries).set({ rateCents: r.rateCents }).where(eq(timeEntries.id, e.id));
        changed++;
      }
      return { changed };
    });
  };
}
