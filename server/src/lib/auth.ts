import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { sessions, users } from '../db/schema.js';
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
}

export const COOKIE = 'sid';
export const hashPassword = (pw: string) => hash(pw);
export const verifyPassword = (h: string, pw: string) => verify(h, pw).catch(() => false);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(db: Db, userId: string) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.sessionDays * 86_400_000);
  await db.insert(sessions).values({ id: sha(token), userId, expiresAt });
  return { token, expiresAt };
}

export const destroySession = (db: Db, token: string) => db.delete(sessions).where(eq(sessions.id, sha(token)));

export async function userFromToken(db: Db, token: string | undefined): Promise<AuthUser | null> {
  if (!token) return null;
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      state: users.state,
      theme: users.theme,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sha(token)), gt(sessions.expiresAt, new Date()), eq(users.active, true)));
  if (!row) return null;
  return { ...row, state: effectiveState(row.state, await getSettings(db)), theme: row.theme as AuthUser['theme'] };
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
    if (!req.user) return reply.code(401).send({ error: 'Nicht angemeldet' });
    if (roles.length && !roles.includes(req.user.role)) return reply.code(403).send({ error: 'Keine Berechtigung' });
  };

export const isPrivileged = (u: AuthUser) => u.role === 'chef';
