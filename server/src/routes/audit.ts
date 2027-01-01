import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { requireRole } from '../lib/auth.js';
import { queryAudit } from '../lib/audit.js';
import { uuid } from '../lib/http.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Aktivitätsprotokoll: nur Chefs; gelesen wird nur, geändert oder gelöscht wird nie */
export function auditRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.get('/admin/audit', { preHandler: requireRole('chef') }, async (req) => {
      const q = z.object({ from: day.optional(), to: day.optional(), userId: uuid.optional(), entity: z.string().max(60).optional(), q: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
      return queryAudit(db, q);
    });
  };
}
