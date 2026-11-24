import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { users, vacationEntitlements } from '../db/schema.js';
import { hashPassword, isPrivileged, requireRole } from '../lib/auth.js';
import { STATE_CODES } from '../lib/holidays.js';
import { dateStr, HttpError, uuid } from '../lib/http.js';

const publicCols = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  state: users.state,
  weeklyHours: users.weeklyHours,
  employmentStart: users.employmentStart,
  active: users.active,
};

const userBody = z.object({
  email: z.string().email().transform((s) => s.toLowerCase()),
  name: z.string().min(1),
  role: z.enum(['admin', 'manager', 'employee']),
  state: z.enum(STATE_CODES as [string, ...string[]]),
  weeklyHours: z.number().min(0).max(80),
  employmentStart: dateStr.nullable().optional(),
  active: z.boolean().optional(),
});

export function userRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    app.get('/users', async (req) => {
      const rows = await db.select(publicCols).from(users).orderBy(users.name);
      // Mitarbeiter sehen nur Namen/IDs der Kollegen (für Teamkalender), keine Details
      if (!isPrivileged(req.user!))
        return rows.map((u) => (u.id === req.user!.id ? u : { id: u.id, name: u.name, active: u.active }));
      return rows;
    });

    app.post('/users', { preHandler: requireRole('admin') }, async (req, reply) => {
      const body = userBody.extend({ password: z.string().min(10, 'Mindestens 10 Zeichen') }).parse(req.body);
      const { password, ...rest } = body;
      try {
        const [u] = await db
          .insert(users)
          .values({ ...rest, passwordHash: await hashPassword(password) })
          .returning(publicCols);
        return reply.code(201).send(u);
      } catch {
        throw new HttpError(409, 'Diese E-Mail-Adresse ist bereits vergeben');
      }
    });

    app.patch('/users/:id', { preHandler: requireRole('admin') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = userBody
        .partial()
        .extend({ password: z.string().min(10).optional() })
        .parse(req.body);
      const { password, ...rest } = body;
      if (id === req.user!.id && (rest.active === false || (rest.role && rest.role !== 'admin')))
        throw new HttpError(400, 'Du kannst dir nicht selbst Rechte oder Zugang entziehen');
      const [u] = await db
        .update(users)
        .set({ ...rest, ...(password ? { passwordHash: await hashPassword(password) } : {}) })
        .where(eq(users.id, id))
        .returning(publicCols);
      if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
      return u;
    });

    // Urlaubsanspruch je Jahr
    app.get('/users/:id/entitlements', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      if (id !== req.user!.id && !isPrivileged(req.user!)) throw new HttpError(403, 'Keine Berechtigung');
      return db.select().from(vacationEntitlements).where(eq(vacationEntitlements.userId, id)).orderBy(vacationEntitlements.year);
    });

    app.put('/users/:id/entitlements/:year', { preHandler: requireRole('admin') }, async (req) => {
      const { id, year } = z.object({ id: uuid, year: z.coerce.number().int().min(2000).max(2100) }).parse(req.params);
      const body = z.object({ days: z.number().min(0).max(366), carryover: z.number().min(0).max(366).default(0) }).parse(req.body);
      const [row] = await db
        .insert(vacationEntitlements)
        .values({ userId: id, year, ...body })
        .onConflictDoUpdate({ target: [vacationEntitlements.userId, vacationEntitlements.year], set: body })
        .returning();
      return row;
    });

    app.delete('/users/:id/entitlements/:year', { preHandler: requireRole('admin') }, async (req) => {
      const { id, year } = z.object({ id: uuid, year: z.coerce.number() }).parse(req.params);
      await db.delete(vacationEntitlements).where(and(eq(vacationEntitlements.userId, id), eq(vacationEntitlements.year, year)));
      return { ok: true };
    });
  };
}
