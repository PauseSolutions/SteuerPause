import { and, eq, isNotNull, sql } from 'drizzle-orm';

import type { FastifyInstance } from 'fastify';

import { z } from 'zod';

import type { Db } from '../db/index.js';

import { visibleInvoices } from '../lib/clientAccess.js';
import { invoicePdfs, invoiceReminderPdfs, invoiceReminders, invoices } from '../db/schema.js';

import { requireRole } from '../lib/auth.js';

import { HttpError } from '../lib/http.js';

import { sha256 } from '../lib/pdfSign.js';

const uuid = z.string().uuid();

/**
 * Dokumentenablage (DMS) für Chefs: alle festgeschriebenen Dokumente (Rechnungen, Stornorechnungen, Mahnungen) liegen
 * automatisch hier, geordnet nach Mandant (Kunde zum Zeitpunkt der Rechnung) und Jahr. Nur lesen und herunterladen:
 * es gibt weder Hochladen noch Löschen noch Ändern (zusätzlich sperren Datenbank-Trigger jede Änderung).
 * Die PDFs liegen in der Datenbank (nicht im Container) und überstehen damit jeden Neuaufbau des Servers.
 */
export function registerDms(app: FastifyInstance, db: Db) {
  const chef = { preHandler: requireRole('chef') };
  type Cu = { name?: string; number?: string };

  const docs = async (role?: 'chef' | 'ma') => { // ohne Rolle: alle (Integritätsprüfung)
    const inv = await db.select({
      id: invoices.id, number: invoices.number, kind: invoices.kind, issueDate: invoices.issueDate, customer: invoices.customer, sha: invoices.pdfSha256, gross: invoices.grossCents,
      archivedAt: invoices.pdfArchivedAt, signedBy: invoices.pdfSignedBy, size: sql<number>`octet_length(${invoicePdfs.data})`,
    }).from(invoices).innerJoin(invoicePdfs, eq(invoicePdfs.invoiceId, invoices.id)).where(and(isNotNull(invoices.number), role ? visibleInvoices(role) : undefined));
    const rem = await db.select({
      id: invoiceReminders.id, level: invoiceReminders.level, issueDate: invoiceReminders.issueDate, createdAt: invoiceReminders.createdAt, invoiceId: invoices.id, number: invoices.number, customer: invoices.customer,
      sha: invoiceReminderPdfs.sha256, size: sql<number>`octet_length(${invoiceReminderPdfs.data})`,
    }).from(invoiceReminders).innerJoin(invoices, eq(invoices.id, invoiceReminders.invoiceId)).innerJoin(invoiceReminderPdfs, eq(invoiceReminderPdfs.reminderId, invoiceReminders.id)).where(role ? visibleInvoices(role) : undefined);
    const who = (c: unknown) => { const x = (c ?? {}) as Cu; return { customerNumber: x.number ?? '', customerName: x.name ?? '(ohne Kunde)' }; };
    return [
      ...inv.map((d) => ({ type: 'invoice' as const, id: d.id, kind: d.kind === 'storno' ? 'storno' : 'invoice', title: `${d.kind === 'storno' ? 'Stornorechnung' : 'Rechnung'} ${d.number}`, date: d.issueDate, year: d.issueDate.slice(0, 4), ...who(d.customer), invoiceId: d.id, invoiceNumber: d.number, sha256: d.sha, size: Number(d.size), grossCents: d.kind === 'storno' ? -Math.abs(d.gross) : d.gross, signed: !!d.signedBy, archivedAt: d.archivedAt })),
      ...rem.map((d) => ({ type: 'reminder' as const, id: d.id, kind: 'reminder', title: `${d.level}. Mahnung zu ${d.number}`, date: d.issueDate, year: d.issueDate.slice(0, 4), ...who(d.customer), invoiceId: d.invoiceId, invoiceNumber: d.number, sha256: d.sha, size: Number(d.size), grossCents: null as number | null, signed: false, archivedAt: d.createdAt })),
    ].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.title < b.title ? 1 : -1));
  };

  const load = async (type: string, id: string) => {
    if (type === 'invoice') {
      const [r] = await db.select({ data: invoicePdfs.data, sha: invoices.pdfSha256, number: invoices.number, kind: invoices.kind }).from(invoicePdfs).innerJoin(invoices, eq(invoices.id, invoicePdfs.invoiceId)).where(eq(invoicePdfs.invoiceId, id));
      if (!r) throw new HttpError(404, 'Dokument nicht gefunden');
      return { data: r.data, sha: r.sha, name: `${r.kind === 'storno' ? 'Stornorechnung' : 'Rechnung'}_${(r.number ?? '').replace(/[^\w.-]+/g, '_')}.pdf` };
    }
    if (type === 'reminder') {
      const [r] = await db.select({ data: invoiceReminderPdfs.data, sha: invoiceReminderPdfs.sha256, level: invoiceReminders.level, number: invoices.number }).from(invoiceReminderPdfs)
        .innerJoin(invoiceReminders, eq(invoiceReminders.id, invoiceReminderPdfs.reminderId)).innerJoin(invoices, eq(invoices.id, invoiceReminders.invoiceId)).where(eq(invoiceReminderPdfs.reminderId, id));
      if (!r) throw new HttpError(404, 'Dokument nicht gefunden');
      return { data: r.data, sha: r.sha, name: `${r.level}-Mahnung_${(r.number ?? '').replace(/[^\w.-]+/g, '_')}.pdf` };
    }
    throw new HttpError(404, 'Dokument nicht gefunden');
  };

  app.get('/dms/documents', chef, async (req) => ({ documents: await docs(req.user!.role === 'chef' ? 'chef' : 'ma') }));

  app.get('/dms/documents/:type/:id/download', chef, async (req, reply) => {
    const { type, id } = z.object({ type: z.enum(['invoice', 'reminder']), id: uuid }).parse(req.params);
    const inline = (req.query as { inline?: string }).inline === '1';
    const d = await load(type, id);
    if (d.sha && sha256(d.data) !== d.sha) throw new HttpError(500, 'Integritätsfehler: Die Prüfsumme des gespeicherten Dokuments stimmt nicht mehr. Bitte sofort die Administration informieren und ein Datenbank-Backup einspielen.', 'internal');
    return reply.header('content-type', 'application/pdf').header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${d.name}"`).header('x-content-sha256', d.sha ?? sha256(d.data)).send(d.data);
  });

  /** Alle Dokumente gegen ihre Prüfsumme prüfen */
  app.get('/dms/verify', chef, async () => {
    const bad: { type: string; id: string; title: string }[] = [];
    let checked = 0;
    for (const d of await docs()) {
      const f = await load(d.type, d.id);
      checked++;
      if (f.sha && sha256(f.data) !== f.sha) bad.push({ type: d.type, id: d.id, title: d.title });
    }
    return { checked, ok: bad.length === 0, bad };
  });
}
