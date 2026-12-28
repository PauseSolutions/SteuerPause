import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { datevIntegration, invoiceCustomers, invoices } from '../db/schema.js';
import { HttpError } from './http.js';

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

/** Ist DATEV angebunden und aktiv? Dann kommen die Mandanten (Nummer, Name, Status, Betreuer, Zugriff) nur aus DATEV und sind hier nur lesbar. */
export async function datevManaged(db: Db): Promise<boolean> {
  const [r] = await db.select({ on: datevIntegration.enabled }).from(datevIntegration);
  return !!r?.on;
}

export async function assertNotDatevManaged(db: Db) {
  if (await datevManaged(db)) throw new HttpError(409, 'Die Mandanten kommen aus DATEV und lassen sich hier nur ansehen. Bitte in DATEV ändern – der Abgleich läuft stündlich.', 'conflict');
}
