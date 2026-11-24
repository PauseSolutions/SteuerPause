import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { settings } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { STATE_CODES } from '../lib/holidays.js';
import { dateStr } from '../lib/http.js';
import { recalcAbsenceDays } from '../lib/services.js';
import { effectiveLock, getSettings, invalidateSettings } from '../lib/settings.js';

export function settingsRoutes(db: Db) {
  const view = (s: Awaited<ReturnType<typeof getSettings>>) => ({ ...s, effectiveLockedUntil: effectiveLock(s) });

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    // lesen: alle (für die Sperr-Anzeige im Kalender); ändern: Chef
    app.get('/settings', async () => view(await getSettings(db)));

    app.put('/settings', { preHandler: requireRole('chef') }, async (req) => {
      const body = z
        .object({
          lockedUntil: dateStr.nullable(),
          pastDaysLimit: z.number().int().min(0).max(3650).nullable(),
          chefBypassLock: z.boolean(),
          companyState: z.enum(STATE_CODES as [string, ...string[]]),
          companyName: z.string().trim().min(1, 'Bitte einen Firmennamen angeben').max(120),
          sickNoteAfterDays: z.number().int().min(1).max(30).nullable(),
        })
        .partial()
        .parse(req.body);
      await getSettings(db);
      const [s] = await db.update(settings).set(body).where(eq(settings.id, 1)).returning();
      invalidateSettings(db);
      if (body.companyState !== undefined) await recalcAbsenceDays(db);
      return view(s!);
    });
  };
}
