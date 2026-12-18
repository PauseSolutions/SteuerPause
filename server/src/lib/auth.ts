import { effectivePermissions } from './permissions.js';
import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, eq, gt, lt, ne } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { apiKeys, sessions, users } from '../db/schema.js';
import { effectiveState, getSettings } from './settings.js';

export type Role = 'chef' | 'ma';
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** wirksames Bundesland (eigenes oder das der Firma) */
  state: string;
  theme: 'system' | 'light' | 'dark';
  /** eigene Standardzeiten je Wochentag ('1' = Montag … '7' = Sonntag) */
  mustChangePassword: boolean;
  dayTemplates: Record<string, { start: string; end: string; breakAt: string; breakMin: number }> | null;
  /** false = Arbeitsvertrag ohne Zeitbindung (Provision): keine Überstunden */
  timeBinding: boolean;
  /** wirksame Rechte (Teamleitung: alle) */
  permissions: string[];
  /** true, wenn die Anfrage mit einem API-Schlüssel (nicht mit einer Anmeldung) gestellt wurde */
  viaApiKey?: boolean;
}

export const COOKIE = 'sid';
export const hashPassword = (pw: string) => hash(pw);
export const verifyPassword = (h: string, pw: string) => verify(h, pw).catch(() => false);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export type SessionKind = 'web' | 'app';
const ttlMs = (kind: string) => (kind === 'app' ? config.appSessionDays : config.sessionDays) * 86_400_000;

/** Neue Sitzung: zufälliges 256-Bit-Token (nur der SHA-256-Hash wird gespeichert) */
export async function createSession(db: Db, userId: string, opts: { kind?: SessionKind; label?: string | null } = {}) {
  const kind = opts.kind ?? 'web';
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlMs(kind));
  await db.insert(sessions).values({ id: sha(token), userId, expiresAt, kind, label: opts.label ?? null });
  return { token, expiresAt };
}

/** Token aus dem Header „Authorization: Bearer …“ (Apps) oder dem Cookie (Browser) */
export function tokenFromRequest(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  if (h && /^Bearer\s+\S+$/i.test(h)) return h.replace(/^Bearer\s+/i, '');
  return req.cookies[COOKIE];
}

/** Id der Sitzung (Hash) zu einem Token */
export const sessionId = sha;

/** API-Schlüssel beginnen mit „spk_“ (Steuer-Pause-Key) */
export const API_KEY_PREFIX = 'spk_';
export const hashApiKey = sha;
export const newApiKey = () => `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;

/** Alle Sitzungen einer Person beenden (außer der übergebenen, z. B. der aktuellen); räumt nebenbei abgelaufene auf */
export async function revokeSessions(db: Db, userId: string, keepToken?: string) {
  await db.delete(sessions).where(and(eq(sessions.userId, userId), keepToken ? ne(sessions.id, sha(keepToken)) : undefined));
  await purgeExpiredSessions(db);
}

export const purgeExpiredSessions = (db: Db) => db.delete(sessions).where(lt(sessions.expiresAt, new Date()));

export const destroySession = (db: Db, token: string) => db.delete(sessions).where(eq(sessions.id, sha(token)));

export async function userFromToken(db: Db, token: string | undefined): Promise<AuthUser | null> {
  if (!token) return null;
  if (token.startsWith(API_KEY_PREFIX)) return userFromApiKey(db, token);
  const sid = sha(token);
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      state: users.state,
      theme: users.theme,
      dayTemplates: users.dayTemplates,
      mustChangePassword: users.mustChangePassword,
      granted: users.permissions,
      timeBinding: users.timeBinding,
      kind: sessions.kind,
      expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sid), gt(sessions.expiresAt, new Date()), eq(users.active, true)));
  if (!row) return null;
  // Gleitende Laufzeit: Wer die Sitzung nutzt, bleibt angemeldet (höchstens ein Schreibzugriff pro Tag)
  const full = ttlMs(row.kind);
  if (row.expiresAt.getTime() - Date.now() < full - 86_400_000) await db.update(sessions).set({ expiresAt: new Date(Date.now() + full) }).where(eq(sessions.id, sid));
  const { kind: _k, expiresAt: _e, granted, ...u } = row;
  return { ...u, state: effectiveState(u.state, await getSettings(db)), theme: u.theme as AuthUser['theme'], permissions: effectivePermissions(u.role, granted) };
}

/** API-Schlüssel: handelt als die Person, die ihn erstellt hat – solange sie aktiv und Teamleitung ist */
async function userFromApiKey(db: Db, token: string): Promise<AuthUser | null> {
  const kid = sha(token);
  const [row] = await db
    .select({ keyId: apiKeys.id, lastUsedAt: apiKeys.lastUsedAt, id: users.id, email: users.email, name: users.name, role: users.role, state: users.state, theme: users.theme, dayTemplates: users.dayTemplates, mustChangePassword: users.mustChangePassword, granted: users.permissions, timeBinding: users.timeBinding })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.createdBy))
    .where(and(eq(apiKeys.keyHash, kid), eq(users.active, true), eq(users.role, 'chef')));
  if (!row) return null;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.keyId)); // höchstens einmal pro Minute schreiben
  const { keyId: _k, lastUsedAt: _l, granted, ...u } = row;
  return { ...u, state: effectiveState(u.state, await getSettings(db)), theme: u.theme as AuthUser['theme'], permissions: effectivePermissions(u.role, granted), viaApiKey: true };
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

/** preHandler-Factory: eingeloggt (+ optional Rolle) */
export const requireRole =
  (...roles: Role[]) =>
  async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: 'Nicht angemeldet', code: 'unauthorized' });
    if (roles.length && !roles.includes(req.user.role)) return reply.code(403).send({ error: 'Keine Berechtigung', code: 'forbidden' });
  };

export const isPrivileged = (u: AuthUser) => u.role === 'chef';

/** preHandler-Factory: eingeloggt und mit einem bestimmten Recht (die Teamleitung hat alle) */
export const requirePermission =
  (key: string) =>
  async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: 'Nicht angemeldet', code: 'unauthorized' });
    if (!req.user.permissions.includes(key)) return reply.code(403).send({ error: 'Dafür fehlt dir das Recht. Bitte die Teamleitung fragen.', code: 'forbidden' });
  };
