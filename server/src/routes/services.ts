import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { services, settings } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { dateStr, HttpError, uuid } from '../lib/http.js';
import { effectiveLock, getSettings } from '../lib/settings.js';

export function serviceRoutes(db: Db) {
  const nameBody = z.object({ name: z.string().trim().min(1).max(80) });
  const dupe = () => new HttpError(409, 'Eine Leistung mit diesem Namen existiert bereits');

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    // Leistungen
    app.get('/services', async () => db.select().from(services).orderBy(services.name));

    app.post('/services', { preHandler: requireRole('chef') }, async (req, reply) => {
      const body = nameBody.parse(req.body);
      try {
        const [s] = await db.insert(services).values(body).returning();
        return reply.code(201).send(s);
      } catch {
        throw dupe();
      }
    });

    app.patch('/services/:id', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = nameBody.extend({ active: z.boolean() }).partial().parse(req.body);
      try {
        const [s] = await db.update(services).set(body).where(eq(services.id, id)).returning();
        if (!s) throw new HttpError(404, 'Leistung nicht gefunden');
        return s;
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw dupe();
      }
    });

    // Einstellungen (lesen: alle – für die Sperr-Anzeige; ändern: Chef)
    const view = (s: Awaited<ReturnType<typeof getSettings>>) => ({ ...s, effectiveLockedUntil: effectiveLock(s) });

    app.get('/settings', async () => view(await getSettings(db)));

    app.put('/settings', { preHandler: requireRole('chef') }, async (req) => {
      const body = z
        .object({
          lockedUntil: dateStr.nullable(),
          autoLockEnabled: z.boolean(),
          autoLockAfterDays: z.number().int().min(1).max(28),
          chefBypassLock: z.boolean(),
          serviceRequired: z.boolean(),
        })
        .partial()
        .parse(req.body);
      await getSettings(db);
      const [s] = await db.update(settings).set(body).where(eq(settings.id, 1)).returning();
      return view(s!);
    });
  };
}
