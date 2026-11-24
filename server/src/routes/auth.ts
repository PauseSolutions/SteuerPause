import { and, desc, eq, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { sessions, users } from '../db/schema.js';
import { COOKIE, createSession, destroySession, hashPassword, purgeExpiredSessions, requireRole, revokeSessions, sessionId, tokenFromRequest, verifyPassword } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';
import { effectiveState, getSettings } from '../lib/settings.js';

let dummyHash: Promise<string> | undefined;

/** Fehlversuche pro E-Mail-Adresse: nach 5 Fehlern in 15 Minuten ist die Anmeldung für diese Adresse kurz gesperrt (zusätzlich zum Limit je IP) */
const fails = new Map<string, { count: number; first: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_FAILS = 5;
function assertNotLocked(email: string) {
  const f = fails.get(email);
  if (!f) return;
  if (Date.now() - f.first > WINDOW_MS) return void fails.delete(email);
  if (f.count >= MAX_FAILS) throw new HttpError(429, 'Zu viele Fehlversuche. Bitte in einigen Minuten erneut versuchen.', 'too_many_attempts');
}
function noteFail(email: string) {
  const f = fails.get(email);
  if (!f || Date.now() - f.first > WINDOW_MS) fails.set(email, { count: 1, first: Date.now() });
  else f.count++;
}

export function authRoutes(db: Db) {
  const rate = { config: { rateLimit: { max: config.loginRateMax, timeWindow: '1 minute' } } };

  /** Prüft E-Mail + Passwort (gleiche Laufzeit, egal ob es den Benutzer gibt) und liefert den Benutzer */
  async function authenticate(body: unknown) {
    const { email: raw, password } = z.object({ email: z.string().email(), password: z.string().min(1).max(500) }).parse(body);
    const email = raw.toLowerCase();
    assertNotLocked(email);
    const [u] = await db.select().from(users).where(eq(users.email, email));
    dummyHash ??= hashPassword('dummy-password');
    const ok = await verifyPassword(u?.passwordHash ?? (await dummyHash), password);
    if (!u || !ok || !u.active) {
      noteFail(email);
      throw new HttpError(401, 'E-Mail oder Passwort falsch', 'invalid_credentials');
    }
    fails.delete(email);
    await purgeExpiredSessions(db);
    return u;
  }
  const publicUser = async (u: typeof users.$inferSelect) => ({ id: u.id, name: u.name, email: u.email, role: u.role, state: effectiveState(u.state, await getSettings(db)), theme: u.theme });

  return async (app: FastifyInstance) => {
    /** Browser-Anmeldung: setzt das Sitzungs-Cookie (HttpOnly) */
    app.post('/auth/login', rate, async (req, reply) => {
      const u = await authenticate(req.body);
      const { token, expiresAt } = await createSession(db, u.id, { kind: 'web' });
      reply.setCookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/', expires: expiresAt });
      return publicUser(u);
    });

    /**
     * App-Anmeldung (iOS/Android): liefert ein Bearer-Token statt eines Cookies.
     * Das Token wird in der Datenbank nur als SHA-256-Hash gespeichert und verlängert sich bei Nutzung (30 Tage).
     */
    app.post('/auth/token', rate, async (req, reply) => {
      const u = await authenticate(req.body);
      const { deviceName } = z.object({ deviceName: z.string().trim().max(80).optional() }).parse(req.body);
      const { token, expiresAt } = await createSession(db, u.id, { kind: 'app', label: deviceName || null });
      reply.header('cache-control', 'no-store');
      return { token, tokenType: 'Bearer', expiresAt, user: await publicUser(u) };
    });

    app.post('/auth/logout', async (req, reply) => {
      const token = tokenFromRequest(req);
      if (token) await destroySession(db, token);
      reply.clearCookie(COOKIE, { path: '/' });
      return { ok: true };
    });

    app.get('/auth/me', { preHandler: requireRole() }, async (req) => req.user);

    /** Eigene angemeldete Geräte/Browser (Sitzungen) */
    app.get('/auth/sessions', { preHandler: requireRole() }, async (req) => {
      const current = tokenFromRequest(req) ? sessionId(tokenFromRequest(req)!) : null;
      const rows = await db.select().from(sessions).where(eq(sessions.userId, req.user!.id)).orderBy(desc(sessions.createdAt));
      return rows.map((s) => ({ id: s.id, kind: s.kind, label: s.label, createdAt: s.createdAt, expiresAt: s.expiresAt, current: s.id === current }));
    });

    /** Alle anderen Sitzungen beenden (z. B. „überall abmelden“) */
    app.delete('/auth/sessions', { preHandler: requireRole() }, async (req) => {
      const token = tokenFromRequest(req);
      await db.delete(sessions).where(and(eq(sessions.userId, req.user!.id), token ? ne(sessions.id, sessionId(token)) : undefined));
      return { ok: true };
    });

    /** Eine einzelne eigene Sitzung beenden */
    app.delete('/auth/sessions/:id', { preHandler: requireRole() }, async (req) => {
      const { id } = z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }).parse(req.params);
      const res = await db.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, req.user!.id))).returning({ id: sessions.id });
      if (!res.length) throw new HttpError(404, 'Sitzung nicht gefunden');
      return { ok: true };
    });

    /** Eigene Darstellung (hell/dunkel/system) – pro Benutzer in der Datenbank gespeichert */
    app.put('/auth/theme', { preHandler: requireRole() }, async (req) => {
      const { theme } = z.object({ theme: z.enum(['system', 'light', 'dark']) }).parse(req.body);
      await db.update(users).set({ theme }).where(eq(users.id, req.user!.id));
      return { theme };
    });

    app.post('/auth/password', { preHandler: requireRole() }, async (req) => {
      const { current, next } = z.object({ current: z.string(), next: z.string().min(10, 'Mindestens 10 Zeichen').max(500) }).parse(req.body);
      const [u] = await db.select().from(users).where(eq(users.id, req.user!.id));
      if (!u || !(await verifyPassword(u.passwordHash, current))) throw new HttpError(400, 'Aktuelles Passwort falsch', 'wrong_password');
      await db.update(users).set({ passwordHash: await hashPassword(next) }).where(eq(users.id, u.id));
      await revokeSessions(db, u.id, tokenFromRequest(req)); // andere Geräte müssen sich neu anmelden
      return { ok: true };
    });
  };
}
