import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { apiKeys, users } from '../db/schema.js';
import { hashApiKey, newApiKey, requireRole } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';

const uuid = z.string().uuid();

/**
 * API-Schlüssel (nur Teamleitung): Jede Teamleitung sieht alle Schlüssel und kann sie anlegen oder widerrufen.
 * Der vollständige Schlüssel wird nur beim Anlegen angezeigt. Verwalten lässt sich das nur mit einer Anmeldung, nicht mit einem Schlüssel.
 */
export function apiKeyRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole('chef'));
    app.addHook('preHandler', async (req) => {
      if (req.user?.viaApiKey) throw new HttpError(403, 'API-Schlüssel können nur mit einer Anmeldung verwaltet werden.', 'forbidden');
    });

    const view = (k: { id: string; name: string; prefix: string; createdAt: Date; lastUsedAt: Date | null; createdByName: string | null; createdBy: string }) => ({
      id: k.id, name: k.name, prefix: k.prefix, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, createdBy: k.createdBy, createdByName: k.createdByName ?? '',
    });

    app.get('/api-keys', async () => {
      const rows = await db
        .select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt, createdBy: apiKeys.createdBy, createdByName: users.name })
        .from(apiKeys)
        .leftJoin(users, eq(users.id, apiKeys.createdBy))
        .orderBy(desc(apiKeys.createdAt));
      return rows.map(view);
    });

    app.post('/api-keys', async (req, reply) => {
      const { name } = z.object({ name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(80) }).parse(req.body);
      const key = newApiKey();
      const [row] = await db.insert(apiKeys).values({ name, keyHash: hashApiKey(key), prefix: key.slice(0, 12), createdBy: req.user!.id }).returning();
      return reply.code(201).send({ ...view({ ...row!, createdByName: req.user!.name }), key });
    });

    app.delete('/api-keys/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const gone = await db.delete(apiKeys).where(eq(apiKeys.id, id)).returning({ id: apiKeys.id });
      if (!gone.length) throw new HttpError(404, 'Schlüssel nicht gefunden');
      return { ok: true };
    });
  };
}
