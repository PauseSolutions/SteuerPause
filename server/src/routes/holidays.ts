import { and, eq, gte, lte } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { companyHolidays } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { holidaysFor, STATES, STATE_CODES } from '../lib/holidays.js';
import { dateStr, uuid } from '../lib/http.js';
import { recalcAbsenceDays } from '../lib/services.js';

export function holidayRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    app.get('/states', async () => Object.entries(STATES).map(([code, name]) => ({ code, name })));

    /** Gesetzliche Feiertage eines Bundeslandes + betriebliche freie Tage */
    app.get('/holidays', async (req) => {
      const q = z
        .object({ year: z.coerce.number().int().min(1990).max(2100), state: z.enum(STATE_CODES as [string, ...string[]]).optional() })
        .parse(req.query);
      const state = q.state ?? req.user!.state;
      const company = await db
        .select()
        .from(companyHolidays)
        .where(and(gte(companyHolidays.date, `${q.year}-01-01`), lte(companyHolidays.date, `${q.year}-12-31`)));
      return [
        ...holidaysFor(q.year, state).map((h) => ({ ...h, kind: 'statutory' as const })),
        ...company.map((c) => ({ id: c.id, date: c.date, name: c.name, kind: 'company' as const, half: c.half })),
      ].sort((a, b) => a.date.localeCompare(b.date));
    });

    app.post('/holidays/company', { preHandler: requireRole('chef') }, async (req, reply) => {
      const body = z.object({ date: dateStr, name: z.string().trim().min(1).max(120), half: z.boolean().default(false) }).parse(req.body);
      const [h] = await db
        .insert(companyHolidays)
        .values(body)
        .onConflictDoUpdate({ target: companyHolidays.date, set: { name: body.name, half: body.half } })
        .returning();
      await recalcAbsenceDays(db);
      return reply.code(201).send(h);
    });

    app.delete('/holidays/company/:id', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      await db.delete(companyHolidays).where(eq(companyHolidays.id, id));
      await recalcAbsenceDays(db);
      return { ok: true };
    });
  };
}
