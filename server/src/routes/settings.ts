import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { settings } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { STATE_CODES } from '../lib/holidays.js';
import { dayTemplateBody } from '../lib/dayTemplate.js';
import { dateStr } from '../lib/http.js';
import { recalcAbsenceDays } from '../lib/services.js';
import { effectiveFutureLimit, effectiveLock, getSettings, invalidateSettings } from '../lib/settings.js';

export function settingsRoutes(db: Db) {
  // Mail-Einstellungen gehören zur Benachrichtigungs-Seite (nur Chef) und werden hier nicht ausgeliefert
  const view = (s: Awaited<ReturnType<typeof getSettings>>) => {
    const { notifyNewRequest: _a, notifyDecision: _b, mailSender: _c, appUrl: _d, mailLastError: _e, mailLastAt: _f, ...rest } = s;
    return { ...rest, effectiveLockedUntil: effectiveLock(s), effectiveFutureUntil: effectiveFutureLimit(s) };
  };

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    // lesen: alle (für die Sperr-Anzeige im Kalender); ändern: Chef
    app.get('/settings', async () => view(await getSettings(db)));

    app.put('/settings', { preHandler: requireRole('chef') }, async (req) => {
      const body = z
        .object({
          lockedUntil: dateStr.nullable(),
          overtimeStart: dateStr.nullable(),
          pastDaysLimit: z.number().int().min(0).max(3650).nullable(),
          futureDaysLimit: z.number().int().min(0).max(3650).nullable(),
          chefBypassLock: z.boolean(),
          companyState: z.enum(STATE_CODES as [string, ...string[]]),
          defaultDay: dayTemplateBody,
          companyName: z.string().trim().min(1, 'Bitte einen Firmennamen angeben').max(120),
          sickNoteAfterDays: z.number().int().min(1).max(30).nullable(),
        })
        .partial()
        .parse(req.body);
      await getSettings(db);
      if (!Object.keys(body).length) return view(await getSettings(db));
      const [s] = await db.update(settings).set(body).where(eq(settings.id, 1)).returning();
      invalidateSettings(db);
      if (body.companyState !== undefined) await recalcAbsenceDays(db);
      return view(s!);
    });
  };
}
