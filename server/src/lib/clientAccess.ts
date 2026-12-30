import { and, eq, not, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { clientAccess, clientBlockRanges, clientBlocks, clients, datevIntegration, datevStaff, invoiceCustomers, invoices, users } from '../db/schema.js';
import type { AuthUser } from './auth.js';
import { nameKey } from './datev.js';
import { HttpError } from './http.js';

type Role = 'chef' | 'ma';

/**
 * Wer Mandanten sehen darf: Jede Rolle (Chef / MA) hat eine Sperrliste (Rechteverwaltung) – gesperrte Mandanten sind unsichtbar,
 * darauf lässt sich keine Zeit buchen, keine Rechnung erstellen und keine vorhandene Rechnung ansehen.
 * Ist DATEV angebunden, sehen Mitarbeiter ohne Verknüpfung zu einem DATEV-Mitarbeiter gar keine Mandanten (auch nicht „Intern“).
 * Die in DATEV für sie zuständigen Mandanten stehen zuerst. (DATEVconnect liefert keine Mandantenberechtigungen.)
 */
export type ClientScope = { kind: 'all' | 'none'; role: Role };

export async function clientScope(db: Db, user: Pick<AuthUser, 'id' | 'role'>): Promise<ClientScope> {
  const role: Role = user.role === 'chef' ? 'chef' : 'ma';
  if (role === 'chef') return { kind: 'all', role };
  const [datev] = await db.select({ on: datevIntegration.enabled }).from(datevIntegration);
  if (!datev?.on) return { kind: 'all', role };
  const [linked] = await db.select({ id: datevStaff.id }).from(datevStaff).where(eq(datevStaff.userId, user.id)).limit(1);
  return { kind: linked ? 'all' : 'none', role };
}

/** „Meine“ Mandanten: ich bin Betreuer oder in DATEV mitzuständig */
export const isMine = (userId: string): SQL =>
  sql`(${clients.ownerId} = ${userId} or exists (select 1 from ${clientAccess} ca where ca.client_id = ${clients.id} and ca.user_id = ${userId}))`;

/** Mandant (Spalte) ist für die Rolle gesperrt: einzeln oder über einen Nummernbereich (nur rein numerische Nummern) */
const blocked = (role: Role, clientIdCol: SQL | AnyColumn): SQL => sql`(
  exists (select 1 from ${clientBlocks} cb where cb.role = ${role} and cb.client_id = ${clientIdCol})
  or exists (
    select 1 from ${clients} bc join ${clientBlockRanges} br on br.role = ${role}
    where bc.id = ${clientIdCol} and bc.number ~ '^[0-9]{1,15}$'
      and (case when bc.number ~ '^[0-9]{1,15}$' then bc.number::bigint end) between br.from_nr and br.to_nr
  ))`;

/** Bedingung für Abfragen auf `clients` */
export const visibleClients = (scope: ClientScope): SQL => (scope.kind === 'none' ? sql`false` : sql`not ${blocked(scope.role, clients.id)}`);

/** Bedingung für Abfragen auf `invoices`: Rechnungen an gesperrte Mandanten sind unsichtbar */
export const visibleInvoices = (role: Role): SQL =>
  sql`not exists (select 1 from ${invoiceCustomers} ic where ic.id = ${invoices.customerId} and ${blocked(role, sql`ic.client_id`)})`;

/** Bedingung für Abfragen auf `invoice_customers` */
export const visibleCustomers = (role: Role): SQL => sql`not ${blocked(role, invoiceCustomers.clientId)}`;

const roleOf = (user: Pick<AuthUser, 'role'>): Role => (user.role === 'chef' ? 'chef' : 'ma');

/** Wirft 404 (wie bei einem unbekannten Mandanten), wenn die Person diesen Mandanten nicht sehen darf */
export async function assertClientAccess(db: Db, user: Pick<AuthUser, 'id' | 'role'>, clientId: string) {
  const [row] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.id, clientId), visibleClients(await clientScope(db, user))));
  if (!row) throw new HttpError(404, 'Mandant nicht gefunden');
}

/** Wirft 404, wenn die Rechnung an einen für die Person gesperrten Mandanten geht (existiert sie nicht, entscheidet die Route) */
export async function assertInvoiceAccess(db: Db, user: Pick<AuthUser, 'role'>, invoiceId: string) {
  const [hidden] = await db.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.id, invoiceId), not(visibleInvoices(roleOf(user)))));
  if (hidden) throw new HttpError(404, 'Rechnung nicht gefunden');
}

/** Wirft 404, wenn der Rechnungskunde zu einem für die Person gesperrten Mandanten gehört */
export async function assertCustomerAccess(db: Db, user: Pick<AuthUser, 'role'>, customerId: string) {
  const [hidden] = await db.select({ id: invoiceCustomers.id }).from(invoiceCustomers).where(and(eq(invoiceCustomers.id, customerId), not(visibleCustomers(roleOf(user)))));
  if (hidden) throw new HttpError(404, 'Kunde nicht gefunden');
}

/** Benutzer aus einer Angabe finden: E-Mail-Adresse oder Name („Anna Beispiel“ = „Beispiel, Anna“); doppelte Namen werden nicht geraten */
export async function userResolver(db: Db): Promise<(who: string) => string | null> {
  const us = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.archived, false));
  const byMail = new Map(us.map((u) => [u.email.toLowerCase(), u.id]));
  const byName = new Map<string, string | null>();
  for (const u of us) { const k = nameKey(u.name); byName.set(k, byName.has(k) ? null : u.id); }
  return (who) => byMail.get(who.toLowerCase()) ?? byName.get(nameKey(who)) ?? null;
}
