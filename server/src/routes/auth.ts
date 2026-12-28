import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SERVER_VERSION } from '../version.js';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { passwordResets, sessions, users } from '../db/schema.js';
import { appBase, passwordResetMail, queueMail } from '../lib/mail.js';
import { effectivePermissions } from '../lib/permissions.js';
import { COOKIE, createSession, destroySession, hashPassword, purgeExpiredSessions, requireRole, revokeSessions, sessionId, tokenFromRequest, verifyPassword } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';
import { dayTemplateBody } from '../lib/dayTemplate.js';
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
  if (fails.size > 10_000) for (const [k, v] of fails) if (Date.now() - v.first > WINDOW_MS) fails.delete(k); // Speicher begrenzen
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
  const publicUser = async (u: typeof users.$inferSelect) => ({ id: u.id, name: u.name, email: u.email, role: u.role, state: effectiveState(u.state, await getSettings(db)), theme: u.theme, mustChangePassword: u.mustChangePassword, dayTemplates: u.dayTemplates ?? null, timeBinding: u.timeBinding, permissions: effectivePermissions(u.role, u.permissions) });

  return async (app: FastifyInstance) => {
    /**
     * Server-Erkennung für die App (öffentlich, ohne Anmeldung): Die App prüft damit, ob unter der eingegebenen Adresse
     * wirklich ein Steuer-Pause-Server läuft, und zeigt den Firmennamen auf dem Anmeldebildschirm.
     */
    app.get('/app-info', async () => ({ app: 'steuer-pause', apiVersion: 1, serverVersion: SERVER_VERSION, companyName: (await getSettings(db)).companyName }));

    /** Browser-Anmeldung: setzt das Sitzungs-Cookie (HttpOnly) */
    app.post('/auth/login', rate, async (req, reply) => {
      const u = await authenticate(req.body);
      const { token, expiresAt } = await createSession(db, u.id, { kind: 'web' });
      reply.setCookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https', path: '/', expires: expiresAt });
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

    /**
     * Passwort vergessen: schickt (wenn es die Adresse gibt) einen Einmal-Link per E-Mail. Die Antwort ist immer gleich –
     * so lässt sich nicht herausfinden, welche Adressen existieren. Diese E-Mail kann nicht abgeschaltet werden.
     */
    app.post('/auth/forgot', rate, async (req) => {
      const { email: raw } = z.object({ email: z.string().email() }).parse(req.body);
      const email = raw.toLowerCase();
      const answer = { ok: true, message: 'Wenn es ein Konto mit dieser Adresse gibt, haben wir dir eine E-Mail mit einem Link geschickt.' };
      const [u] = await db.select().from(users).where(eq(users.email, email));
      if (!u || !u.active || u.archived) return answer;
      // höchstens ein Link pro Minute und Person
      const [recent] = await db.select({ id: passwordResets.id }).from(passwordResets).where(and(eq(passwordResets.userId, u.id), gt(passwordResets.createdAt, new Date(Date.now() - 60_000))));
      if (recent) return answer;
      const base = await appBase(db, req.headers.origin as string | undefined);
      if (!base) { req.log.error('Passwort-vergessen: keine App-Adresse eingestellt (Einstellungen → Benachrichtigungen)'); return answer; }
      const token = randomBytes(32).toString('base64url');
      await db.insert(passwordResets).values({ id: createHash('sha256').update(token).digest('hex'), userId: u.id, expiresAt: new Date(Date.now() + 60 * 60_000) });
      queueMail(db, passwordResetMail(u.name, `${base}/passwort-zuruecksetzen?token=${token}`, u.email));
      return answer;
    });

    /** Neues Passwort mit dem Link aus der E-Mail; beendet alle Sitzungen */
    app.post('/auth/reset', rate, async (req) => {
      const { token, password } = z.object({ token: z.string().min(20).max(200), password: z.string().min(10, 'Mindestens 10 Zeichen').max(500) }).parse(req.body);
      const id = createHash('sha256').update(token).digest('hex');
      const [r] = await db.select().from(passwordResets).where(and(eq(passwordResets.id, id), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())));
      if (!r) throw new HttpError(400, 'Dieser Link ist ungültig oder abgelaufen. Bitte fordere einen neuen an.', 'invalid_token');
      await db.update(users).set({ passwordHash: await hashPassword(password), mustChangePassword: false }).where(eq(users.id, r.userId));
      await db.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.userId, r.userId));
      await revokeSessions(db, r.userId);
      const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, r.userId));
      if (u) fails.delete(u.email);
      return { ok: true };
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
    /** Eigene Ansicht des Teamkalenders: Reihenfolge der Kollegen und ausgeblendete Kollegen (pro Person gespeichert) */
    app.get('/auth/team-order', { preHandler: requireRole() }, async (req) => {
      const [u] = await db.select({ order: users.teamOrder, hidden: users.teamHidden }).from(users).where(eq(users.id, req.user!.id));
      return { ids: u?.order ?? [], hidden: u?.hidden ?? [] };
    });
    app.put('/auth/team-order', { preHandler: requireRole() }, async (req) => {
      const uuids = z.array(z.string().uuid()).max(500);
      const body = z.object({ ids: uuids, hidden: uuids.optional() }).parse(req.body);
      const ids = [...new Set(body.ids)];
      const hidden = body.hidden ? [...new Set(body.hidden)] : undefined;
      await db.update(users).set({ teamOrder: ids.length ? ids : null, ...(hidden ? { teamHidden: hidden.length ? hidden : null } : {}) }).where(eq(users.id, req.user!.id));
      const [u] = await db.select({ hidden: users.teamHidden }).from(users).where(eq(users.id, req.user!.id));
      return { ids, hidden: u?.hidden ?? [] };
    });

    /** Eigene Standardzeiten je Wochentag ('1' = Montag … '7' = Sonntag); ein fehlender oder leerer Tag = Standardtag der Firma */
    app.put('/auth/day-templates', { preHandler: requireRole() }, async (req) => {
      const { templates } = z.object({ templates: z.record(z.string().regex(/^[1-7]$/), dayTemplateBody.nullable()) }).parse(req.body);
      const clean = Object.fromEntries(Object.entries(templates).filter(([, v]) => v)) as Record<string, z.infer<typeof dayTemplateBody>>;
      await db.update(users).set({ dayTemplates: Object.keys(clean).length ? clean : null }).where(eq(users.id, req.user!.id));
      return { dayTemplates: Object.keys(clean).length ? clean : null };
    });
    app.put('/auth/theme', { preHandler: requireRole() }, async (req) => {
      const { theme } = z.object({ theme: z.enum(['system', 'light', 'dark']) }).parse(req.body);
      await db.update(users).set({ theme }).where(eq(users.id, req.user!.id));
      return { theme };
    });

    app.post('/auth/password', { preHandler: requireRole(), ...rate }, async (req) => {
      const { current, next } = z.object({ current: z.string(), next: z.string().min(10, 'Mindestens 10 Zeichen').max(500) }).parse(req.body);
      const [u] = await db.select().from(users).where(eq(users.id, req.user!.id));
      if (!u || !(await verifyPassword(u.passwordHash, current))) throw new HttpError(400, 'Aktuelles Passwort falsch', 'wrong_password');
      await db.update(users).set({ passwordHash: await hashPassword(next), mustChangePassword: false }).where(eq(users.id, u.id));
      await revokeSessions(db, u.id, tokenFromRequest(req)); // andere Geräte müssen sich neu anmelden
      return { ok: true };
    });
  };
}
