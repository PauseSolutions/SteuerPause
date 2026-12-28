import { and, eq, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { clientAccess, clients, datevIntegration, datevStaff, users } from '../db/schema.js';
import type { AuthUser } from './auth.js';
import { nameKey } from './datev.js';
import { HttpError } from './http.js';
import { getSettings } from './settings.js';

/**
 * Wer welche Mandanten sehen darf.
 * Aus (Standard): alle sehen alle. An: Teamleitung sieht alle, Mitarbeiter nur „Intern“, die Mandanten, die sie betreuen,
 * und die für sie freigegebenen. Ist DATEV angebunden, gilt das nur für Mitarbeiter, die mit einem DATEV-Mitarbeiter verknüpft sind –
 * alle anderen sehen nur „Intern“.
 */
export type ClientScope = { kind: 'all' } | { kind: 'internal-only' } | { kind: 'limited'; userId: string };

export async function clientScope(db: Db, user: Pick<AuthUser, 'id' | 'role'>): Promise<ClientScope> {
  if (user.role === 'chef' || !(await getSettings(db)).clientAccessRestricted) return { kind: 'all' };
  const [datev] = await db.select({ on: datevIntegration.enabled }).from(datevIntegration);
  if (datev?.on) {
    const [linked] = await db.select({ id: datevStaff.id }).from(datevStaff).where(eq(datevStaff.userId, user.id)).limit(1);
    if (!linked) return { kind: 'internal-only' };
  }
  return { kind: 'limited', userId: user.id };
}

/** Bedingung für Abfragen auf `clients` (undefined = keine Einschränkung) */
export function visibleClients(scope: ClientScope): SQL | undefined {
  if (scope.kind === 'all') return undefined;
  const internal = eq(clients.kind, 'internal');
  if (scope.kind === 'internal-only') return internal;
  return or(internal, eq(clients.ownerId, scope.userId), sql`exists (select 1 from ${clientAccess} ca where ca.client_id = ${clients.id} and ca.user_id = ${scope.userId})`);
}

/** Wirft 404 (wie bei einem unbekannten Mandanten), wenn die Person diesen Mandanten nicht sehen darf */
export async function assertClientAccess(db: Db, user: Pick<AuthUser, 'id' | 'role'>, clientId: string) {
  const scope = await clientScope(db, user);
  if (scope.kind === 'all') return;
  const [row] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.id, clientId), visibleClients(scope)));
  if (!row) throw new HttpError(404, 'Mandant nicht gefunden');
}

/** Benutzer aus einer Angabe finden: E-Mail-Adresse oder Name („Anna Beispiel“ = „Beispiel, Anna“); doppelte Namen werden nicht geraten */
export async function userResolver(db: Db): Promise<(who: string) => string | null> {
  const us = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.archived, false));
  const byMail = new Map(us.map((u) => [u.email.toLowerCase(), u.id]));
  const byName = new Map<string, string | null>();
  for (const u of us) { const k = nameKey(u.name); byName.set(k, byName.has(k) ? null : u.id); }
  return (who) => byMail.get(who.toLowerCase()) ?? byName.get(nameKey(who)) ?? null;
}
