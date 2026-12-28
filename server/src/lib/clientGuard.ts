import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { invoiceCustomers, invoices } from '../db/schema.js';

/**
 * Mandanten, zu denen es schon ausgestellte Rechnungen gibt (Kunde ist mit dem Mandanten verknüpft, Rechnung hat eine Nummer).
 * Ihre Nummer, ihr Name und ihr Status bleiben beim DATEV-Abgleich unverändert, und sie lassen sich nicht löschen.
 * Die Rechnungen selbst sind davon unabhängig: Sie tragen eine feste Kopie der Kundendaten (GoBD).
 */
export async function clientsWithInvoices(db: Db): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ clientId: invoiceCustomers.clientId })
    .from(invoices)
    .innerJoin(invoiceCustomers, eq(invoiceCustomers.id, invoices.customerId))
    .where(and(isNotNull(invoices.number), isNotNull(invoiceCustomers.clientId)));
  return new Set(rows.map((r) => r.clientId!));
}
