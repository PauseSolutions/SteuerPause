import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { settings, users } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';
import { mailHint, mailReady, sendMailNow, testMail } from '../lib/mail.js';
import type { GraphError } from '../lib/m365.js';
import { getSettings, invalidateSettings } from '../lib/settings.js';

/** E-Mail-Benachrichtigungen (nur Chef): An/Aus je Benachrichtigung, Absender, App-Adresse, Testversand */
export function notificationRoutes(db: Db) {
  const view = async () => {
    const s = await getSettings(db);
    return {
      notifyNewRequest: s.notifyNewRequest,
      notifyDecision: s.notifyDecision,
      /** Passwort-vergessen ist immer aktiv */
      notifyPasswordReset: true as const,
      mailSender: s.mailSender ?? '',
      appUrl: s.appUrl ?? '',
      ready: await mailReady(db),
      lastError: s.mailLastError,
      lastSentAt: s.mailLastAt,
    };
  };

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole('chef'));

    app.get('/integrations/notifications', async () => view());

    app.put('/integrations/notifications', async (req) => {
      const body = z
        .object({
          notifyNewRequest: z.boolean(),
          notifyDecision: z.boolean(),
          mailSender: z.string().trim().max(320).refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Der Absender muss eine E-Mail-Adresse sein.'),
          appUrl: z.string().trim().max(300).refine((v) => v === '' || /^https?:\/\/[^\s/]+[^\s]*$/.test(v), 'Die App-Adresse muss mit https:// beginnen, z. B. https://beta.steuer-pause.de'),
        })
        .partial()
        .parse(req.body);
      await getSettings(db);
      const set = {
        ...(body.notifyNewRequest !== undefined ? { notifyNewRequest: body.notifyNewRequest } : {}),
        ...(body.notifyDecision !== undefined ? { notifyDecision: body.notifyDecision } : {}),
        ...(body.mailSender !== undefined ? { mailSender: body.mailSender || null } : {}),
        ...(body.appUrl !== undefined ? { appUrl: body.appUrl.replace(/\/+$/, '') || null } : {}),
      };
      if (Object.keys(set).length) await db.update(settings).set(set).where(eq(settings.id, 1));
      invalidateSettings(db);
      return view();
    });

    /** Testnachricht an die eigene Adresse des angemeldeten Chefs */
    app.post('/integrations/notifications/test', async (req) => {
      if (!(await mailReady(db))) return { ok: false, message: 'Bitte zuerst die Office-365-Zugangsdaten (Reiter Office 365) und das Absender-Postfach eintragen und speichern.' };
      const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, req.user!.id));
      if (!me) throw new HttpError(404, 'Benutzer nicht gefunden');
      try {
        await sendMailNow(db, testMail(me.email));
        await db.update(settings).set({ mailLastError: null, mailLastAt: new Date() }).where(eq(settings.id, 1));
        invalidateSettings(db);
        return { ok: true, message: `Testnachricht an ${me.email} gesendet.` };
      } catch (e) {
        const err = e as GraphError;
        const message = `${err.message}${mailHint(err)}`;
        await db.update(settings).set({ mailLastError: message }).where(eq(settings.id, 1));
        invalidateSettings(db);
        return { ok: false, message };
      }
    });
  };
}
