import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { clientAccess, clients, datevIntegration, datevStaff, users } from '../db/schema.js';
import type { AuthUser } from './auth.js';
import { nameKey } from './datev.js';
import { HttpError } from './http.js';

/**
 * Wer Mandanten sehen darf: die Teamleitung immer alle. Ist DATEV angebunden, sehen Mitarbeiter alle Mandanten, wenn sie mit
 * einem DATEV-Mitarbeiter verknüpft sind (die in DATEV für sie zuständigen stehen zuerst) – sonst gar keine, auch nicht „Intern“.
 * Ohne DATEV sehen alle alle. (DATEVconnect liefert nur die Zuständigkeit je Mandant, keine Mandantenberechtigungen.)
 */
export type ClientScope = { kind: 'all' } | { kind: 'none' };

export async function clientScope(db: Db, user: Pick<AuthUser, 'id' | 'role'>): Promise<ClientScope> {
  if (user.role === 'chef') return { kind: 'all' };
  const [datev] = await db.select({ on: datevIntegration.enabled }).from(datevIntegration);
  if (!datev?.on) return { kind: 'all' };
  const [linked] = await db.select({ id: datevStaff.id }).from(datevStaff).where(eq(datevStaff.userId, user.id)).limit(1);
  return linked ? { kind: 'all' } : { kind: 'none' };
}

/** „Meine“ Mandanten: ich bin Betreuer oder in DATEV mitzuständig */
export const isMine = (userId: string): SQL =>
  sql`(${clients.ownerId} = ${userId} or exists (select 1 from ${clientAccess} ca where ca.client_id = ${clients.id} and ca.user_id = ${userId}))`;

/** Bedingung für Abfragen auf `clients` (undefined = keine Einschränkung) */
export const visibleClients = (scope: ClientScope): SQL | undefined => (scope.kind === 'none' ? sql`false` : undefined);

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
