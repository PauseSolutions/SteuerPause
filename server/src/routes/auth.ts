import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { users } from '../db/schema.js';
import { COOKIE, createSession, destroySession, hashPassword, purgeExpiredSessions, requireRole, revokeSessions, verifyPassword } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';
import { effectiveState, getSettings } from '../lib/settings.js';
import type { Db } from '../db/index.js';

let dummyHash: Promise<string> | undefined;

export function authRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.post(
      '/auth/login',
      { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
      async (req, reply) => {
        const { email, password } = z
          .object({ email: z.string().email(), password: z.string().min(1) })
          .parse(req.body);
        const [u] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
        // gleiche Laufzeit, egal ob der Benutzer existiert (kein User-Enumeration-Timing)
        dummyHash ??= hashPassword('dummy-password');
        const ok = await verifyPassword(u?.passwordHash ?? (await dummyHash), password);
        if (!u || !ok || !u.active) throw new HttpError(401, 'E-Mail oder Passwort falsch');
        await purgeExpiredSessions(db);
        const { token, expiresAt } = await createSession(db, u.id);
        reply.setCookie(COOKIE, token, {
          httpOnly: true,
          sameSite: 'lax',
          secure: config.isProd,
          path: '/',
          expires: expiresAt,
        });
        return { id: u.id, name: u.name, email: u.email, role: u.role, state: effectiveState(u.state, await getSettings(db)), theme: u.theme };
      },
    );

    app.post('/auth/logout', async (req, reply) => {
      const token = req.cookies[COOKIE];
      if (token) await destroySession(db, token);
      reply.clearCookie(COOKIE, { path: '/' });
      return { ok: true };
    });

    app.get('/auth/me', { preHandler: requireRole() }, async (req) => req.user);

    /** Eigene Darstellung (hell/dunkel/system) – pro Benutzer in der Datenbank gespeichert */
    app.put('/auth/theme', { preHandler: requireRole() }, async (req) => {
      const { theme } = z.object({ theme: z.enum(['system', 'light', 'dark']) }).parse(req.body);
      await db.update(users).set({ theme }).where(eq(users.id, req.user!.id));
      return { theme };
    });

    app.post('/auth/password', { preHandler: requireRole() }, async (req) => {
      const { current, next } = z
        .object({ current: z.string(), next: z.string().min(10, 'Mindestens 10 Zeichen') })
        .parse(req.body);
      const [u] = await db.select().from(users).where(eq(users.id, req.user!.id));
      if (!u || !(await verifyPassword(u.passwordHash, current))) throw new HttpError(400, 'Aktuelles Passwort falsch');
      await db.update(users).set({ passwordHash: await hashPassword(next) }).where(eq(users.id, u.id));
      await revokeSessions(db, u.id, req.cookies[COOKIE]); // andere Geräte müssen sich neu anmelden
      return { ok: true };
    });
  };
}
