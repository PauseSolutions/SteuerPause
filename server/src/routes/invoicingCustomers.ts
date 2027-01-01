import { and, asc, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';

import type { FastifyInstance } from 'fastify';

import { z } from 'zod';

import type { Db } from '../db/index.js';

import { clients, clientServices, timeEntries, users, invoiceCustomers, invoices } from '../db/schema.js';

import { assertClientAccess, visibleCustomers } from '../lib/clientAccess.js';
import { HttpError } from '../lib/http.js';

import { getInvoiceSettings, missingCustomer } from '../lib/invoiceSettings.js';

const uuid = z.string().uuid();
const txt = (max = 300) => z.string().max(max).default('');

const customerBody = z.object({
  number: txt(40), name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(200), contact: txt(200), street: txt(200), zip: txt(20), city: txt(100),
  country: txt(80).default('Deutschland'), email: txt(200), phone: txt(60), vatId: txt(30), leitwegId: txt(50), notes: txt(2000), clientId: uuid.nullish(),
});

export function registerCustomers(app: FastifyInstance, db: Db) {
    /* ------------------------------------------------ Kunden */
    app.get('/invoicing/customers', async (req) => {
      const q = z.object({ q: z.string().optional(), archived: z.enum(['true', 'false']).optional() }).parse(req.query);
      const where = and(
        visibleCustomers(req.user!.role === 'chef' ? 'chef' : 'ma'),
        q.archived === 'true' ? undefined : eq(invoiceCustomers.archived, false),
        q.q ? or(ilike(invoiceCustomers.name, `%${q.q}%`), ilike(invoiceCustomers.number, `%${q.q}%`), ilike(invoiceCustomers.city, `%${q.q}%`)) : undefined,
      );
      const eInv = (await getInvoiceSettings(db)).workflow.eInvoice;
      return (await db.select().from(invoiceCustomers).where(where).orderBy(asc(invoiceCustomers.name))).map((c) => ({ ...c, missing: missingCustomer(c, eInv) }));
    });
    app.post('/invoicing/customers', async (req, reply) => {
      const body = customerBody.parse(req.body);
      if (!body.number) {
        const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(invoiceCustomers)) as [{ n: number }];
        body.number = `K-${1000 + n + 1}`;
      }
      await assertClientFree(body.clientId, undefined);
      const [c] = await db.insert(invoiceCustomers).values(body).returning();
      return reply.code(201).send(c);
    });
    /** Ein Mandant lässt sich nur mit einem Kunden verknüpfen */
    const assertClientFree = async (clientId: string | null | undefined, selfId: string | undefined) => {
      if (!clientId) return;
      const [cl] = await db.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId));
      if (!cl) throw new HttpError(404, 'Mandant nicht gefunden');
      const [other] = await db.select({ id: invoiceCustomers.id, name: invoiceCustomers.name }).from(invoiceCustomers).where(and(eq(invoiceCustomers.clientId, clientId), selfId ? ne(invoiceCustomers.id, selfId) : undefined));
      if (other) throw new HttpError(409, `Dieser Mandant ist schon mit dem Kunden „${other.name}“ verknüpft.`, 'conflict');
    };

    /** Mandant als Kunde übernehmen: legt den Kunden an (Nummer und Name des Mandanten) oder liefert den bereits verknüpften */
    app.post('/invoicing/customers/from-client', async (req, reply) => {
      const { clientId } = z.object({ clientId: uuid }).parse(req.body);
      await assertClientAccess(db, req.user!, clientId);
      const [cl] = await db.select().from(clients).where(eq(clients.id, clientId));
      if (!cl) throw new HttpError(404, 'Mandant nicht gefunden');
      if (cl.kind === 'internal') throw new HttpError(400, '„Intern“ ist kein Kunde', 'validation');
      const [linked] = await db.select().from(invoiceCustomers).where(eq(invoiceCustomers.clientId, clientId));
      if (linked) return linked;
      // gleiche Nummer schon als Kunde vorhanden (z. B. früher von Hand angelegt) → verknüpfen statt doppelt anlegen
      const [same] = cl.number ? await db.select().from(invoiceCustomers).where(and(eq(invoiceCustomers.number, cl.number), sql`${invoiceCustomers.clientId} is null`)) : [];
      if (same) {
        const [c] = await db.update(invoiceCustomers).set({ clientId }).where(eq(invoiceCustomers.id, same.id)).returning();
        return c;
      }
      const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(invoiceCustomers)) as [{ n: number }];
      const [c] = await db.insert(invoiceCustomers).values({ number: cl.number ?? `K-${1000 + n + 1}`, name: cl.name, clientId, street: cl.street, zip: cl.zip, city: cl.city, country: cl.country || 'Deutschland', email: cl.email, phone: cl.phone }).returning();
      return reply.code(201).send(c);
    });

    /** Bisher auf den verknüpften Mandanten gebuchte Zeiten – für die Rechnungsstellung (optional nach Zeitraum) */
    app.get('/invoicing/customers/:id/times', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.query);
      const [cust] = await db.select().from(invoiceCustomers).where(eq(invoiceCustomers.id, id));
      if (!cust) throw new HttpError(404, 'Kunde nicht gefunden');
      if (cust.clientId) await assertClientAccess(db, req.user!, cust.clientId);
      if (!cust.clientId) return { linked: false, client: null, totalMinutes: 0, count: 0, byService: [], byUser: [], entries: [] };
      const [cl] = await db.select({ id: clients.id, name: clients.name, number: clients.number }).from(clients).where(eq(clients.id, cust.clientId));
      const where = and(
        eq(timeEntries.clientId, cust.clientId), sql`${timeEntries.endedAt} is not null`,
        q.from ? sql`${timeEntries.startedAt} >= ${new Date(`${q.from}T00:00:00`)}` : undefined,
        q.to ? sql`${timeEntries.startedAt} < ${new Date(new Date(`${q.to}T00:00:00`).getTime() + 86_400_000)}` : undefined,
      );
      const minutes = sql<number>`round(extract(epoch from (${timeEntries.endedAt} - ${timeEntries.startedAt})) / 60)::int`;
      const [entries, byService, byUser] = await Promise.all([
        db.select({ id: timeEntries.id, startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt, userName: users.name, serviceName: clientServices.name, extra: clientServices.extra, description: timeEntries.description, minutes })
          .from(timeEntries).innerJoin(users, eq(users.id, timeEntries.userId)).leftJoin(clientServices, eq(clientServices.id, timeEntries.serviceId)).where(where).orderBy(desc(timeEntries.startedAt)).limit(500),
        db.select({ serviceName: sql<string>`coalesce(${clientServices.name}, 'Ohne Leistung')`, minutes: sql<number>`coalesce(sum(round(extract(epoch from (${timeEntries.endedAt} - ${timeEntries.startedAt})) / 60)), 0)::int`, count: sql<number>`count(*)::int` })
          .from(timeEntries).leftJoin(clientServices, eq(clientServices.id, timeEntries.serviceId)).where(where).groupBy(clientServices.name).orderBy(desc(sql`3`)),
        db.select({ userName: users.name, minutes: sql<number>`coalesce(sum(round(extract(epoch from (${timeEntries.endedAt} - ${timeEntries.startedAt})) / 60)), 0)::int`, count: sql<number>`count(*)::int` })
          .from(timeEntries).innerJoin(users, eq(users.id, timeEntries.userId)).where(where).groupBy(users.id, users.name).orderBy(desc(sql`2`)),
      ]);
      // „Extra Arbeit“ (später gesondert abzurechnen): vollständig und chronologisch, zusätzlich zur normalen Liste
      const extraEntries = await db.select({ id: timeEntries.id, startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt, userName: users.name, serviceName: clientServices.name, extra: clientServices.extra, description: timeEntries.description, minutes })
        .from(timeEntries).innerJoin(users, eq(users.id, timeEntries.userId)).innerJoin(clientServices, eq(clientServices.id, timeEntries.serviceId)).where(and(where, eq(clientServices.extra, true))).orderBy(asc(timeEntries.startedAt));
      const extraMinutes = extraEntries.reduce((n, r) => n + r.minutes, 0);
      const totalMinutes = byService.reduce((n, r) => n + r.minutes, 0);
      return { linked: true, client: cl ?? null, totalMinutes, count: byService.reduce((n, r) => n + r.count, 0), byService, byUser, entries, extraEntries, extraMinutes };
    });
    app.patch('/invoicing/customers/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = customerBody.partial().extend({ archived: z.boolean().optional() }).parse(req.body);
      await assertClientFree(body.clientId, id);
      const [c] = await db.update(invoiceCustomers).set(body).where(eq(invoiceCustomers.id, id)).returning();
      if (!c) throw new HttpError(404, 'Kunde nicht gefunden');
      return c;
    });
    app.delete('/invoicing/customers/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const used = await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.customerId, id)).limit(1);
      if (used.length) throw new HttpError(409, 'Zu diesem Kunden gibt es Rechnungen – er kann nur archiviert werden.', 'conflict');
      const gone = await db.delete(invoiceCustomers).where(eq(invoiceCustomers.id, id)).returning({ id: invoiceCustomers.id });
      if (!gone.length) throw new HttpError(404, 'Kunde nicht gefunden');
      return { ok: true };
    });


}
