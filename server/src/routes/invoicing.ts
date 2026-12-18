import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { STANDARD_SERVICES } from '../data/standard-services.js';
import type { Db } from '../db/index.js';
import { clients, clientServices, timeEntries, invoiceCustomers, invoiceEvents, invoiceItems, invoiceServices, invoiceTemplates, invoicePdfs, invoices, invoiceSettings, signingCert, users } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { generateSelfSigned, readP12, sha256, signPdf, verifySignature } from '../lib/pdfSign.js';
import { requirePermission, requireRole, type Role } from '../lib/auth.js';
import { appBase, customerInvoiceMail, invoiceWorkflowMail, mailHint, mailReady, queueMail, sendMailNow, type InvoiceWorkflowKind } from '../lib/mail.js';
import { GraphError } from '../lib/m365.js';
import { effectivePermissions } from '../lib/permissions.js';
import { HttpError } from '../lib/http.js';
import { invoiceTotals, itemNetCents } from '../lib/invoiceCalc.js';
import { renderInvoicePdf, type PdfInvoice } from '../lib/invoicePdf.js';
import { buildEInvoiceXml, einvoiceProblems } from '../lib/invoiceXml.js';
import { counterKey, designSchema, formatNumber, getInvoiceSettings, missingCustomer, missingSettings, saveInvoiceSettings, settingsSchema, type InvoiceSettings } from '../lib/invoiceSettings.js';
import { compare, expectKey, fetchLaw, getActive, resetActive, saveActive } from '../lib/stbvvUpdate.js';
import { feeCents, fullFeeCents, STBVV_TABLE_NAMES, type StbvvTable } from '../lib/stbvv.js';
import { config } from '../config.js';
import { localDate } from '../lib/dates.js';

const uuid = z.string().uuid();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Datum als JJJJ-MM-TT');
const tableEnum = z.enum(['A', 'B', 'C']);
const txt = (max = 300) => z.string().max(max).default('');
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const customerBody = z.object({
  number: txt(40), name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(200), contact: txt(200), street: txt(200), zip: txt(20), city: txt(100),
  country: txt(80).default('Deutschland'), email: txt(200), phone: txt(60), vatId: txt(30), leitwegId: txt(50), notes: txt(2000), clientId: uuid.nullish(),
});
const serviceBody = z.object({
  name: z.string().trim().min(1, 'Bitte eine Bezeichnung angeben').max(200), description: txt(2000), area: txt(100), kind: z.enum(['fixed', 'hourly', 'stbvv']).default('fixed'),
  unit: txt(30).default('Stk.'), unitPriceCents: z.number().int().min(0).max(1_000_000_000).default(0), taxRate: z.number().min(0).max(100).default(19),
  stbvvTable: tableEnum.nullish(), tenthFrom: z.number().min(0).max(100).nullish(), tenthTo: z.number().min(0).max(100).nullish(), tenthDefault: z.number().min(0).max(100).nullish(),
  valueLabel: txt(200), valueMin: z.number().min(0).nullish(), paragraph: txt(100), active: z.boolean().default(true),
});
const stbvvItem = z.object({ table: tableEnum, value: z.number().min(0).max(1e12), tenth: z.number().min(0).max(100), paragraph: txt(100), valueLabel: txt(200) });
const itemBody = z.object({
  serviceId: uuid.nullish(), title: z.string().trim().min(1, 'Jede Position braucht eine Bezeichnung').max(300), description: txt(3000),
  quantity: z.number().min(0).max(1e9).default(1), unit: txt(30).default('Stk.'), unitPriceCents: z.number().int().min(-1_000_000_000).max(1_000_000_000).default(0),
  discountPct: z.number().min(0).max(100).default(0), taxRate: z.number().min(0).max(100).default(19),
  stbvv: stbvvItem.nullish(), priceOverride: z.boolean().default(false),
});
const invoiceBody = z.object({
  customerId: uuid.nullish(), issueDate: dateStr, serviceFrom: dateStr.nullish(), serviceTo: dateStr.nullish(), dueDate: dateStr.nullish(),
  title: txt(80).default('Rechnung'), reference: txt(120), intro: txt(3000), outro: txt(3000), smallBusiness: z.boolean().default(false),
  discountPct: z.number().min(0).max(100).default(0), discountCents: z.number().int().min(0).max(1_000_000_000).default(0),
  items: z.array(itemBody).max(200).default([]),
});

export function invoicingRoutes(db: Db) {
  const today = () => localDate(new Date(), config.timezone);

  const customerSnap = (c: typeof invoiceCustomers.$inferSelect) => ({ number: c.number, name: c.name, contact: c.contact, street: c.street, zip: c.zip, city: c.city, country: c.country, email: c.email, vatId: c.vatId, leitwegId: c.leitwegId });

  /** Positionen vorbereiten: StBVV-Gebühren werden serverseitig berechnet, Beträge gerundet, Summen gebildet */
  function prepareItems(items: z.infer<typeof itemBody>[], smallBusiness: boolean, tables: Awaited<ReturnType<typeof getActive>>['tables'], discount?: { pct: number; cents: number }) {
    const rows = items.map((it, i) => {
      let unitPriceCents = it.unitPriceCents;
      let quantity = it.quantity;
      if (it.stbvv && !it.priceOverride) { unitPriceCents = feeCents(it.stbvv.table, it.stbvv.value, it.stbvv.tenth, tables); quantity = 1; }
      const row = { position: i, serviceId: it.serviceId ?? null, title: it.title, description: it.description, quantity, unit: it.unit, unitPriceCents, discountPct: it.discountPct, taxRate: it.taxRate, stbvv: it.stbvv ?? null };
      return { ...row, netCents: itemNetCents(row) };
    });
    return { rows, totals: invoiceTotals(rows, smallBusiness, discount) };
  }

  async function loadInvoice(id: string) {
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, id));
    if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
    const items = await db.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.position));
    return { inv, items };
  }
  const view = (inv: typeof invoices.$inferSelect, items: (typeof invoiceItems.$inferSelect)[]) => ({
    id: inv.id, number: inv.number, status: inv.status, customerId: inv.customerId, customer: inv.customer, issueDate: inv.issueDate, serviceFrom: inv.serviceFrom, serviceTo: inv.serviceTo,
    dueDate: inv.dueDate, title: inv.title, reference: inv.reference, intro: inv.intro, outro: inv.outro, smallBusiness: inv.smallBusiness,
    xmlAvailable: !!inv.xmlZugferd, xrechnungAvailable: !!inv.xmlXrechnung, discountPct: inv.discountPct, discountCents: inv.discountCents, discountAmountCents: inv.discountAmountCents, subtotalCents: inv.netCents + inv.discountAmountCents, netCents: inv.netCents, taxCents: inv.taxCents, grossCents: inv.grossCents, taxBreakdown: inv.taxBreakdown, paidAt: inv.paidAt, createdAt: inv.createdAt, updatedAt: inv.updatedAt,
    items: items.map((i) => ({ id: i.id, serviceId: i.serviceId, title: i.title, description: i.description, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate, netCents: i.netCents, stbvv: i.stbvv })),
  });

  async function docFor(inv: typeof invoices.$inferSelect, items: (typeof invoiceItems.$inferSelect)[], opts: { settings?: InvoiceSettings; storno?: { number: string; date: string } | null } = {}) {
    const settings = opts.settings ?? await getInvoiceSettings(db);
    const seller = inv.seller as { company: InvoiceSettings['company']; bank: InvoiceSettings['bank'] } | null;
    const s: InvoiceSettings = seller ? { ...settings, company: seller.company, bank: seller.bank } : settings;
    const doc: PdfInvoice = {
      number: inv.number, status: inv.status, storno: opts.storno ?? null, title: inv.title, reference: inv.reference, intro: inv.intro, outro: inv.outro, issueDate: inv.issueDate, serviceFrom: inv.serviceFrom,
      serviceTo: inv.serviceTo, dueDate: inv.dueDate, smallBusiness: inv.smallBusiness, customer: inv.customer as PdfInvoice['customer'],
      items: items.map((i) => ({ title: i.title, description: i.description, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate, netCents: i.netCents, stbvv: i.stbvv as PdfInvoice['items'][number]['stbvv'] })),
      totals: { subtotalCents: inv.netCents + inv.discountAmountCents, discountAmountCents: inv.discountAmountCents, discountPct: inv.discountPct, netCents: inv.netCents, taxCents: inv.taxCents, grossCents: inv.grossCents, breakdown: inv.taxBreakdown as PdfInvoice['totals']['breakdown'] },
    };
    return { s, doc };
  }
  async function pdfFor(inv: typeof invoices.$inferSelect, items: (typeof invoiceItems.$inferSelect)[], opts: { settings?: InvoiceSettings; storno?: { number: string; date: string } | null } = {}) {
    const { s, doc } = await docFor(inv, items, opts);
    return renderInvoicePdf(s, doc, undefined, inv.status !== 'draft' ? inv.xmlZugferd ?? undefined : undefined);
  }

  type ArchiveExec = Pick<Db, 'select' | 'insert' | 'update'>;
  /** Das fertige PDF (bei vorhandenem Zertifikat signiert) unveränderlich ablegen: Prüfsumme (SHA-256) und Verkettung mit der vorherigen Rechnung */
  async function archivePdf(exec: ArchiveExec, id: string, settings: InvoiceSettings) {
    const [inv] = await exec.select().from(invoices).where(eq(invoices.id, id));
    if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
    const items = await exec.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.position));
    let ref: { number: string; date: string } | null = null;
    if (inv.cancelsId) { const [o] = await exec.select({ number: invoices.number, date: invoices.issueDate }).from(invoices).where(eq(invoices.id, inv.cancelsId)); if (o?.number) ref = { number: o.number, date: o.date }; }
    let pdf = await pdfFor(inv, items, { settings, storno: ref });
    const [cert] = await exec.select().from(signingCert).where(eq(signingCert.id, 1));
    let signedBy: string | null = null;
    if (cert) {
      if (cert.validTo < new Date()) throw new HttpError(409, `Das Signatur-Zertifikat ist abgelaufen (${cert.validTo.toLocaleDateString('de-DE')}). Bitte unter Einstellungen → Rechnungen erneuern.`, 'conflict');
      try { pdf = await signPdf(pdf, cert.p12, decryptSecret(cert.passwordEnc), `Rechnung ${inv.number ?? ''} freigegeben`, settings.company.name); signedBy = cert.subject; }
      catch (e) { throw new HttpError(500, `Das PDF konnte nicht signiert werden: ${(e as Error).message}`); }
    }
    const sha = sha256(pdf);
    const [prev] = await exec.select({ h: invoices.pdfChainHash }).from(invoices).where(sql`${invoices.pdfChainHash} is not null`).orderBy(desc(invoices.pdfArchivedAt)).limit(1);
    const chain = sha256(`${prev?.h ?? 'GENESIS'}|${inv.number ?? ''}|${sha}`);
    await exec.insert(invoicePdfs).values({ invoiceId: id, data: pdf }).onConflictDoUpdate({ target: invoicePdfs.invoiceId, set: { data: pdf } });
    await exec.update(invoices).set({ pdfSha256: sha, pdfChainHash: chain, pdfArchivedAt: new Date(), pdfSignedBy: signedBy }).where(eq(invoices.id, id));
    return pdf;
  }
  /** Archiviertes PDF; ältere Rechnungen ohne Archiv werden beim ersten Abruf nachträglich archiviert */
  async function storedPdf(inv: typeof invoices.$inferSelect): Promise<Buffer> {
    const [row] = await db.select().from(invoicePdfs).where(eq(invoicePdfs.invoiceId, inv.id));
    if (row) return row.data;
    return archivePdf(db, inv.id, await getInvoiceSettings(db));
  }

  /* ------------------------------------------------ Freigabe-Ablauf: Rechte, Verlauf, Benachrichtigungen */
  const hasP = (req: FastifyRequest, key: string) => !!req.user?.permissions.includes(key);
  const isApprover = (req: FastifyRequest) => hasP(req, 'invoices_approve');
  const isSender = (req: FastifyRequest) => hasP(req, 'invoices_send');
  type Exec = Pick<Db, 'insert' | 'select'>;
  const logEvent = async (exec: Exec, invoiceId: string, user: { id: string; name: string } | undefined, kind: string, note = '') => {
    await exec.insert(invoiceEvents).values({ invoiceId, userId: user?.id ?? null, userName: user?.name ?? '', kind, note });
  };
  /** Wer die Rechnung gerade bearbeiten, abgeben, freigeben … darf (der Server prüft jede Aktion, die Oberfläche zeigt nur passende Knöpfe) */
  const capsFor = (req: FastifyRequest, inv: typeof invoices.$inferSelect, fourEyes: boolean) => {
    const me = req.user!.id, mine = inv.createdBy === me, approver = isApprover(req), sender = isSender(req);
    const owner = inv.status === 'review' ? inv.submittedBy : inv.createdBy;
    const fourEyesBlocked = fourEyes && owner === me;
    return {
      edit: (inv.status === 'draft' && (mine || approver)) || (inv.status === 'review' && approver),
      delete: inv.status === 'draft' && (mine || approver),
      submit: inv.status === 'draft' && (mine || approver),
      withdraw: inv.status === 'review' && (mine || approver),
      returnBack: inv.status === 'review' && approver,
      approve: (inv.status === 'draft' || inv.status === 'review') && approver && !fourEyesBlocked,
      approveBlockedByFourEyes: (inv.status === 'draft' || inv.status === 'review') && approver && fourEyesBlocked,
      send: sender && (inv.status === 'open' || inv.status === 'paid' || inv.kind === 'storno'),
      markPaid: sender && inv.kind !== 'storno' && (inv.status === 'open' || inv.status === 'paid'),
      cancel: approver && inv.status === 'open' && inv.kind !== 'storno',
    };
  };
  async function viewFor(req: FastifyRequest, inv: typeof invoices.$inferSelect, items: (typeof invoiceItems.$inferSelect)[]) {
    const settings = await getInvoiceSettings(db);
    const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, inv.id)).orderBy(asc(invoiceEvents.createdAt));
    const [creator] = inv.createdBy ? await db.select({ name: users.name }).from(users).where(eq(users.id, inv.createdBy)) : [];
    const lastFlow = [...events].reverse().find((e) => ['returned', 'submitted', 'withdrawn', 'created'].includes(e.kind));
    const [orig] = inv.cancelsId ? await db.select({ number: invoices.number, issueDate: invoices.issueDate }).from(invoices).where(eq(invoices.id, inv.cancelsId)) : [];
    const [storno] = await db.select({ id: invoices.id, number: invoices.number }).from(invoices).where(eq(invoices.cancelsId, inv.id));
    return {
      ...view(inv, items),
      kind: inv.kind, cancelsId: inv.cancelsId, cancelsNumber: orig?.number ?? null, cancelsDate: orig?.issueDate ?? null, stornoId: storno?.id ?? null, stornoNumber: storno?.number ?? null,
      pdfSha256: inv.pdfSha256, pdfChainHash: inv.pdfChainHash, pdfArchivedAt: inv.pdfArchivedAt, pdfSignedBy: inv.pdfSignedBy,
      createdBy: inv.createdBy, createdByName: creator?.name ?? '', submittedAt: inv.submittedAt, approvedAt: inv.approvedAt, sentAt: inv.sentAt, sentTo: inv.sentTo,
      returned: inv.status === 'draft' && lastFlow?.kind === 'returned',
      events: events.map((e) => ({ id: e.id, kind: e.kind, userName: e.userName, note: e.note, createdAt: e.createdAt })),
      can: capsFor(req, inv, settings.workflow.fourEyes),
    };
  }
  async function usersWith(key: string, exceptId?: string) {
    const rows = await db.select({ id: users.id, email: users.email, name: users.name, role: users.role, permissions: users.permissions, active: users.active, archived: users.archived }).from(users);
    return rows.filter((u) => u.active && !u.archived && u.id !== exceptId && effectivePermissions(u.role as Role, u.permissions).includes(key));
  }
  /** Benachrichtigung per E-Mail (nicht blockierend; ohne eingerichteten Versand passiert nichts) */
  async function notify(req: FastifyRequest, kind: InvoiceWorkflowKind, inv: typeof invoices.$inferSelect, to: { email: string; name: string }[], comment?: string) {
    if (!to.length || !(await mailReady(db))) return;
    const base = await appBase(db, `${req.protocol}://${req.headers.host}`);
    if (!base) return;
    const info = { label: inv.number ?? (inv.reference || inv.title || 'Rechnungsentwurf'), customer: (inv.customer as { name?: string }).name ?? '', amount: `${(inv.grossCents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })} €`, actor: req.user!.name, comment };
    for (const u of to) queueMail(db, invoiceWorkflowMail(kind, info, `${base}/rechnungen/${inv.id}`, u.email, u.name));
  }
  const fillMail = (t: string, inv: typeof invoices.$inferSelect, company: InvoiceSettings['company']) => t
    .replace(/\{Rechnungsnummer\}/g, inv.number ?? '').replace(/\{Datum\}/g, inv.issueDate.split('-').reverse().join('.')).replace(/\{Fälligkeit\}/g, (inv.dueDate ?? '').split('-').reverse().join('.'))
    .replace(/\{Kunde\}/g, (inv.customer as { name?: string }).name ?? '').replace(/\{Betrag\}/g, `${(inv.grossCents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })} €`)
    .replace(/\{Firma\}/g, company.name).replace(/\{Ansprechperson\}/g, company.contactName);

  /** Alles, was eine Rechnung zum Abgeben/Freigeben braucht: Pflichtangaben der Einstellungen, Kundenanschrift, Positionen – gibt den aktuellen Kundenstand zurück */
  async function assertIssuable(exec: Pick<Db, 'select'>, cur: typeof invoices.$inferSelect, items: (typeof invoiceItems.$inferSelect)[], settings: InvoiceSettings) {
    if (!(cur.customer as { name?: string }).name) throw new HttpError(400, 'Bitte zuerst einen Kunden auswählen.', 'validation');
    if (!items.length) throw new HttpError(400, 'Bitte mindestens eine Position anlegen.', 'validation');
    const miss = missingSettings(settings);
    if (miss.length) throw new HttpError(400, `Bitte zuerst unter Einstellungen → Rechnungen ergänzen: ${miss.join(', ')}.`, 'validation');
    // Kundendaten aktuell übernehmen (der Kunde kann seit dem Speichern ergänzt worden sein)
    const [cust] = cur.customerId ? await exec.select().from(invoiceCustomers).where(eq(invoiceCustomers.id, cur.customerId)) : [];
    const customerNow = cust ? customerSnap(cust) : (cur.customer as ReturnType<typeof customerSnap>);
    const missC = missingCustomer(customerNow);
    if (missC.length) throw new HttpError(400, `Beim Kunden fehlen Angaben: ${missC.join(', ')}. Bitte beim Kunden ergänzen und die Rechnung neu speichern.`, 'validation');
    return customerNow;
  }

  /** Neue Rechnungen nur, wenn alle Pflichtangaben in den Einstellungen stehen */
  async function requireReadySettings() {
    const miss = missingSettings(await getInvoiceSettings(db));
    if (miss.length) throw new HttpError(400, `Bitte zuerst unter Einstellungen → Rechnungen ergänzen: ${miss.join(', ')}.`, 'validation');
  }

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());
    app.addHook('preHandler', requirePermission('invoices'));
    const chefOnly = { preHandler: requireRole('chef') };

    /* ------------------------------------------------ Einstellungen und Design */
    app.get('/invoicing/settings', async () => getInvoiceSettings(db));
    app.get('/invoicing/readiness', async () => { const missing = missingSettings(await getInvoiceSettings(db)); return { ready: missing.length === 0, missing }; });
    app.put('/invoicing/settings', chefOnly, async (req) => {
      const cur = await getInvoiceSettings(db);
      const body = settingsSchema.parse(req.body);
      const next = { ...body, numbering: { pattern: body.numbering.pattern, counters: cur.numbering.counters } }; // Zähler führt nur der Server
      await saveInvoiceSettings(db, next);
      return next;
    });
    /** Vorschau mit Beispieldaten (auch mit noch nicht gespeichertem Design) */
    app.post('/invoicing/preview-pdf', chefOnly, async (req, reply) => {
      const body = z.object({ design: designSchema.optional(), settings: settingsSchema.optional() }).parse(req.body ?? {});
      const saved = await getInvoiceSettings(db);
      const settings = body.settings ? { ...body.settings, numbering: saved.numbering } : saved;
      const items = [
        { title: 'Einkommensteuererklärung 2025', description: 'Erstellung der Einkommensteuererklärung inkl. Anlagen', quantity: 1, unit: 'Stk.', unitPriceCents: feeCents('A', 48000, 3), discountPct: 0, taxRate: 19, stbvv: { table: 'A', value: 48000, tenth: 3, paragraph: '§ 24 Abs. 1 Nr. 1 StBVV', valueLabel: 'Summe der positiven Einkünfte' } },
        { title: 'Laufende Buchführung Oktober', description: '', quantity: 1, unit: 'Monat', unitPriceCents: 18000, discountPct: 0, taxRate: 19, stbvv: null },
        { title: 'Beratungsgespräch', description: 'Telefonische Beratung', quantity: 1.5, unit: 'Std.', unitPriceCents: 16500, discountPct: 10, taxRate: 19, stbvv: null },
      ].map((i) => ({ ...i, netCents: itemNetCents(i) }));
      const totals = invoiceTotals(items, settings.defaults.smallBusiness);
      const issueDate = today();
      const pdf = await renderInvoicePdf(settings, {
        number: formatNumber(settings.numbering.pattern, 1, issueDate), status: 'open', title: settings.defaults.title, reference: 'Beispiel', intro: settings.defaults.intro, outro: settings.defaults.outro,
        issueDate, serviceFrom: addDays(issueDate, -30), serviceTo: issueDate, dueDate: addDays(issueDate, settings.defaults.paymentDays), smallBusiness: settings.defaults.smallBusiness,
        customer: { number: 'K-1001', name: 'Mustermann GmbH', contact: 'Max Mustermann', street: 'Musterstraße 1', zip: '12345', city: 'Musterstadt', country: 'Deutschland' }, items, totals,
      }, body.design);
      return reply.header('content-type', 'application/pdf').header('content-disposition', 'inline; filename="vorschau.pdf"').send(pdf);
    });

    /* ------------------------------------------------ Kunden */
    app.get('/invoicing/customers', async (req) => {
      const q = z.object({ q: z.string().optional(), archived: z.enum(['true', 'false']).optional() }).parse(req.query);
      const where = and(
        q.archived === 'true' ? undefined : eq(invoiceCustomers.archived, false),
        q.q ? or(ilike(invoiceCustomers.name, `%${q.q}%`), ilike(invoiceCustomers.number, `%${q.q}%`), ilike(invoiceCustomers.city, `%${q.q}%`)) : undefined,
      );
      return (await db.select().from(invoiceCustomers).where(where).orderBy(asc(invoiceCustomers.name))).map((c) => ({ ...c, missing: missingCustomer(c) }));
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
      if (!cust.clientId) return { linked: false, client: null, totalMinutes: 0, count: 0, byService: [], byUser: [], entries: [] };
      const [cl] = await db.select({ id: clients.id, name: clients.name, number: clients.number }).from(clients).where(eq(clients.id, cust.clientId));
      const where = and(
        eq(timeEntries.clientId, cust.clientId), sql`${timeEntries.endedAt} is not null`,
        q.from ? sql`${timeEntries.startedAt} >= ${new Date(`${q.from}T00:00:00`)}` : undefined,
        q.to ? sql`${timeEntries.startedAt} < ${new Date(new Date(`${q.to}T00:00:00`).getTime() + 86_400_000)}` : undefined,
      );
      const minutes = sql<number>`round(extract(epoch from (${timeEntries.endedAt} - ${timeEntries.startedAt})) / 60)::int`;
      const [entries, byService, byUser] = await Promise.all([
        db.select({ id: timeEntries.id, startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt, userName: users.name, serviceName: clientServices.name, description: timeEntries.description, minutes })
          .from(timeEntries).innerJoin(users, eq(users.id, timeEntries.userId)).leftJoin(clientServices, eq(clientServices.id, timeEntries.serviceId)).where(where).orderBy(desc(timeEntries.startedAt)).limit(500),
        db.select({ serviceName: sql<string>`coalesce(${clientServices.name}, 'Ohne Leistung')`, minutes: sql<number>`coalesce(sum(round(extract(epoch from (${timeEntries.endedAt} - ${timeEntries.startedAt})) / 60)), 0)::int`, count: sql<number>`count(*)::int` })
          .from(timeEntries).leftJoin(clientServices, eq(clientServices.id, timeEntries.serviceId)).where(where).groupBy(clientServices.name).orderBy(desc(sql`3`)),
        db.select({ userName: users.name, minutes: sql<number>`coalesce(sum(round(extract(epoch from (${timeEntries.endedAt} - ${timeEntries.startedAt})) / 60)), 0)::int`, count: sql<number>`count(*)::int` })
          .from(timeEntries).innerJoin(users, eq(users.id, timeEntries.userId)).where(where).groupBy(users.id, users.name).orderBy(desc(sql`2`)),
      ]);
      const totalMinutes = byService.reduce((n, r) => n + r.minutes, 0);
      return { linked: true, client: cl ?? null, totalMinutes, count: byService.reduce((n, r) => n + r.count, 0), byService, byUser, entries };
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

    /* ------------------------------------------------ Leistungen, Standardkatalog, Gebührenrechner */
    app.get('/invoicing/services', async () => db.select().from(invoiceServices).orderBy(asc(invoiceServices.area), asc(invoiceServices.name)));
    app.post('/invoicing/services', chefOnly, async (req, reply) => {
      const [s] = await db.insert(invoiceServices).values({ ...serviceBody.parse(req.body), source: 'custom' }).returning();
      return reply.code(201).send(s);
    });
    app.patch('/invoicing/services/:id', chefOnly, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const [s] = await db.update(invoiceServices).set(serviceBody.partial().parse(req.body)).where(eq(invoiceServices.id, id)).returning();
      if (!s) throw new HttpError(404, 'Leistung nicht gefunden');
      return s;
    });
    app.delete('/invoicing/services', chefOnly, async () => {
      const gone = await db.delete(invoiceServices).returning({ id: invoiceServices.id });
      return { deleted: gone.length };
    });
    app.delete('/invoicing/services/:id', chefOnly, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const gone = await db.delete(invoiceServices).where(eq(invoiceServices.id, id)).returning({ id: invoiceServices.id });
      if (!gone.length) throw new HttpError(404, 'Leistung nicht gefunden');
      return { ok: true };
    });
    /** Standardkatalog (z. B. Gebühren nach StBVV): zum Ansehen und Übernehmen in den eigenen Katalog */
    app.get('/invoicing/standard-services', async () => {
      const have = new Set((await db.select({ k: invoiceServices.standardKey }).from(invoiceServices)).map((r) => r.k));
      return STANDARD_SERVICES.map((s) => ({ ...s, imported: have.has(s.key) }));
    });
    app.post('/invoicing/services/import-standard', chefOnly, async (req) => {
      const { keys } = z.object({ keys: z.array(z.string()).max(500).optional() }).parse(req.body ?? {});
      const have = new Set((await db.select({ k: invoiceServices.standardKey }).from(invoiceServices)).map((r) => r.k));
      const pick = STANDARD_SERVICES.filter((s) => !have.has(s.key) && (!keys || keys.includes(s.key)));
      if (pick.length) await db.insert(invoiceServices).values(pick.map((s) => ({ name: s.name, description: s.description, area: s.area, kind: s.kind, unit: s.unit, unitPriceCents: s.unitPriceCents ?? 0, taxRate: 19, stbvvTable: s.stbvvTable ?? null, tenthFrom: s.tenthFrom ?? null, tenthTo: s.tenthTo ?? null, tenthDefault: s.tenthDefault ?? null, valueLabel: s.valueLabel ?? '', valueMin: s.valueMin ?? null, paragraph: s.paragraph, source: 'standard', standardKey: s.key })));
      return { imported: pick.length };
    });
    app.get('/invoicing/stbvv/fee', async (req) => {
      const q = z.object({ table: tableEnum, value: z.coerce.number().min(0).max(1e12), tenth: z.coerce.number().min(0).max(100).default(10) }).parse(req.query);
      const tables = (await getActive(db)).tables;
      const full = fullFeeCents(q.table, q.value, tables);
      return { table: q.table, tableName: STBVV_TABLE_NAMES[q.table as StbvvTable], value: q.value, tenth: q.tenth, fullFeeCents: full, feeCents: feeCents(q.table, q.value, q.tenth, tables) };
    });
    app.get('/invoicing/stbvv/tables', async () => { const a = await getActive(db); return { source: a.source, names: STBVV_TABLE_NAMES, tables: a.tables, custom: a.custom, appliedAt: a.appliedAt }; });
    /* Gebührenverordnung auf Änderungen prüfen und aktualisieren (nur Chefs) */
    app.post('/invoicing/stbvv/check', chefOnly, async () => {
      const f = await fetchLaw();
      return compare(await getActive(db), f);
    });
    app.post('/invoicing/stbvv/apply', chefOnly, async (req) => {
      const { expect } = z.object({ expect: z.string().min(1) }).parse(req.body);
      const f = await fetchLaw();
      if (expectKey(f) !== expect) throw new HttpError(409, 'Die Verordnung hat sich seit der Prüfung geändert. Bitte erneut prüfen.', 'conflict');
      await saveActive(db, f);
      return { applied: true, ...(await (async () => { const a = await getActive(db); return { source: a.source, appliedAt: a.appliedAt }; })()) };
    });
    /** Gespeicherte Tabellen verwerfen und frisch von gesetze-im-internet.de laden (ohne Vergleich). Schlägt der Abruf fehl, bleibt alles wie es war. */
    app.post('/invoicing/stbvv/reload', chefOnly, async () => {
      const f = await fetchLaw();
      await saveActive(db, f);
      const a = await getActive(db);
      return { reloaded: true, source: a.source, appliedAt: a.appliedAt };
    });
    app.post('/invoicing/stbvv/reset', chefOnly, async () => { await resetActive(db); return { reset: true }; });

    /* ------------------------------------------------ Rechnungen */
    app.get('/invoicing/summary', async () => {
      const t = today();
      const all = await db.select({ status: invoices.status, gross: invoices.grossCents, net: invoices.netCents, due: invoices.dueDate, issue: invoices.issueDate, paidAt: invoices.paidAt }).from(invoices);
      const sum = (a: { gross: number }[]) => a.reduce((s, r) => s + r.gross, 0);
      const open = all.filter((r) => r.status === 'open');
      const overdue = open.filter((r) => r.due && r.due < t);
      const year = t.slice(0, 4);
      const issued = all.filter((r) => (r.status === 'open' || r.status === 'paid') && r.issue.startsWith(year));
      return { draftCount: all.filter((r) => r.status === 'draft').length, reviewCount: all.filter((r) => r.status === 'review').length, openCount: open.length, openCents: sum(open), overdueCount: overdue.length, overdueCents: sum(overdue), yearNetCents: issued.reduce((s, r) => s + r.net, 0), yearGrossCents: sum(issued), paidYearCents: sum(all.filter((r) => r.status === 'paid' && r.paidAt?.startsWith(year))) };
    });
    const isReleased = (r: { status: string }) => r.status !== 'draft' && r.status !== 'review';
    app.get('/invoicing/invoices', async (req) => {
      const q = z.object({ status: z.enum(['draft', 'review', 'approved', 'sent', 'open', 'paid', 'cancelled', 'overdue', 'storno']).optional(), payment: z.enum(['open', 'overdue', 'paid', 'cancelled']).optional(), q: z.string().optional(), customerId: uuid.optional(), year: z.coerce.number().int().optional() }).parse(req.query);
      const rows = await db.select().from(invoices).orderBy(desc(invoices.issueDate), desc(invoices.createdAt)).limit(1000);
      const t = today();
      const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
      // „Zurückgegeben“: Entwürfe, bei denen die letzte Ablauf-Station eine Rückgabe war
      const flow = await db.select({ invoiceId: invoiceEvents.invoiceId, kind: invoiceEvents.kind }).from(invoiceEvents).where(inArray(invoiceEvents.kind, ['created', 'submitted', 'withdrawn', 'returned'])).orderBy(asc(invoiceEvents.createdAt));
      const last = new Map<string, string>(); for (const e of flow) last.set(e.invoiceId, e.kind);
      return rows
        // Bearbeitung (intern): Entwurf → Zur Freigabe → Freigegeben → Versendet; Zahlung (Kundenseite): offen / überfällig / bezahlt
        .filter((r) => (!q.status ? true : q.status === 'storno' ? r.kind === 'storno' : q.status === 'approved' ? isReleased(r) : q.status === 'sent' ? isReleased(r) && !!r.sentAt && r.kind !== 'storno' : q.status === 'cancelled' ? r.status === 'cancelled' && r.kind !== 'storno' : q.status === 'overdue' ? r.status === 'open' && !!r.dueDate && r.dueDate < t : r.status === q.status))
        .filter((r) => (!q.payment ? true : (q.payment === 'overdue' ? r.status === 'open' && !!r.dueDate && r.dueDate < t : q.payment === 'open' ? r.status === 'open' : r.status === q.payment)))
        .filter((r) => !q.customerId || r.customerId === q.customerId)
        .filter((r) => !q.year || r.issueDate.startsWith(String(q.year)))
        .filter((r) => !q.q || `${r.number ?? ''} ${(r.customer as { name?: string }).name ?? ''} ${r.reference}`.toLowerCase().includes(q.q.toLowerCase()))
        .map((r) => ({ id: r.id, kind: r.kind, number: r.number, status: r.status, customerName: (r.customer as { name?: string }).name ?? '', customerId: r.customerId, issueDate: r.issueDate, dueDate: r.dueDate, grossCents: r.grossCents, netCents: r.netCents, paidAt: r.paidAt, overdue: r.status === 'open' && !!r.dueDate && r.dueDate < t, reference: r.reference, createdBy: r.createdBy, createdByName: names.get(r.createdBy ?? '') ?? '', submittedAt: r.submittedAt, sentAt: r.sentAt, returned: r.status === 'draft' && last.get(r.id) === 'returned' }));
    });
    app.get('/invoicing/invoices/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv, items } = await loadInvoice(id);
      return viewFor(req, inv, items);
    });

    /* ------------------------------------------------ Dokumentensicherheit: Signatur-Zertifikat und Prüfung der archivierten PDFs */
    const certView = async () => {
      const [c] = await db.select().from(signingCert).where(eq(signingCert.id, 1));
      return c ? { configured: true, subject: c.subject, issuer: c.issuer, fingerprint: c.fingerprint, validFrom: c.validFrom, validTo: c.validTo, selfSigned: c.selfSigned, expired: c.validTo < new Date() } : { configured: false };
    };
    const saveCert = async (p12: Buffer, password: string) => {
      const info = readP12(p12, password);
      const v = { p12, passwordEnc: encryptSecret(password), subject: info.subject, issuer: info.issuer, fingerprint: info.fingerprint, validFrom: info.validFrom, validTo: info.validTo, selfSigned: info.selfSigned };
      await db.insert(signingCert).values({ id: 1, ...v }).onConflictDoUpdate({ target: signingCert.id, set: v });
    };
    app.get('/invoicing/signing', chefOnly, async () => certView());
    /** Eigenes (selbstsigniertes) Zertifikat erzeugen: schützt vor Veränderung, ist aber keiner Zertifizierungsstelle bekannt */
    app.post('/invoicing/signing/generate', chefOnly, async () => {
      const g = generateSelfSigned((await getInvoiceSettings(db)).company.name || 'Steuer-Pause', randomBytes(18).toString('base64url'));
      await saveCert(g.p12, g.password);
      return certView();
    });
    app.post('/invoicing/signing/upload', chefOnly, async (req) => {
      const b = z.object({ p12Base64: z.string().min(100).max(400_000), password: z.string().max(200) }).parse(req.body);
      await saveCert(Buffer.from(b.p12Base64, 'base64'), b.password);
      return certView();
    });
    app.delete('/invoicing/signing', chefOnly, async () => { await db.delete(signingCert); return certView(); });

    /** Prüfung einer archivierten Rechnung: Prüfsumme, Signatur und Verkettung */
    const archivedChain = () => db.select({ id: invoices.id, number: invoices.number, sha: invoices.pdfSha256, chain: invoices.pdfChainHash, signedBy: invoices.pdfSignedBy, at: invoices.pdfArchivedAt }).from(invoices).where(sql`${invoices.pdfChainHash} is not null`).orderBy(asc(invoices.pdfArchivedAt), asc(invoices.createdAt));
    async function verifyOne(row: Awaited<ReturnType<typeof archivedChain>>[number], prevChain: string) {
      const [f] = await db.select().from(invoicePdfs).where(eq(invoicePdfs.invoiceId, row.id));
      const problems: string[] = [];
      if (!f) return { id: row.id, number: row.number, ok: false, problems: ['Das archivierte PDF fehlt.'], sha256: row.sha, signature: { signed: false, intact: false, coversWholeFile: false } as ReturnType<typeof verifySignature> };
      const actual = sha256(f.data);
      if (actual !== row.sha) problems.push('Die Prüfsumme stimmt nicht mehr – das PDF wurde verändert.');
      const sig = verifySignature(f.data);
      if (row.signedBy && !sig.intact) problems.push('Die digitale Signatur ist ungültig oder fehlt.');
      if (sha256(`${prevChain}|${row.number ?? ''}|${row.sha}`) !== row.chain) problems.push('Die Verkettung mit den übrigen Rechnungen stimmt nicht – ein Dokument wurde ersetzt, entfernt oder eingefügt.');
      return { id: row.id, number: row.number, ok: problems.length === 0, problems, sha256: actual, signature: sig };
    }
    app.get('/invoicing/invoices/:id/verify', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const chain = await archivedChain();
      const i = chain.findIndex((r) => r.id === id);
      if (i < 0) return { archived: false, ok: false, problems: ['Für diese Rechnung gibt es noch kein archiviertes PDF.'] };
      return { archived: true, ...(await verifyOne(chain[i]!, i > 0 ? chain[i - 1]!.chain! : 'GENESIS')), checkedAt: new Date() };
    });
    app.get('/invoicing/verify-all', chefOnly, async () => {
      const chain = await archivedChain();
      const results = [];
      for (let i = 0; i < chain.length; i++) results.push(await verifyOne(chain[i]!, i > 0 ? chain[i - 1]!.chain! : 'GENESIS'));
      return { total: results.length, okCount: results.filter((r) => r.ok).length, problems: results.filter((r) => !r.ok).map((r) => ({ number: r.number, id: r.id, problems: r.problems })), headChain: chain.at(-1)?.chain ?? null, checkedAt: new Date() };
    });
    /** Eine PDF-Datei hochladen und prüfen: stammt sie unverändert aus diesem Archiv? */
    app.post('/invoicing/verify-upload', { bodyLimit: 12_000_000 }, async (req) => {
      const { fileBase64 } = z.object({ fileBase64: z.string().min(20) }).parse(req.body);
      const buf = Buffer.from(fileBase64, 'base64');
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'Das ist keine PDF-Datei.', 'validation');
      const sha = sha256(buf);
      const [hit] = await db.select({ id: invoices.id, number: invoices.number, kind: invoices.kind, issueDate: invoices.issueDate }).from(invoices).where(eq(invoices.pdfSha256, sha));
      return { sha256: sha, size: buf.length, match: hit ?? null, signature: verifySignature(buf) };
    });

    /* ------------------------------------------------ Rechnungsvorlagen (Standard-Rechnungen) */
    const templateBody = z.object({
      name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(100), description: txt(300), title: txt(80), intro: txt(3000), outro: txt(3000),
      discountPct: z.number().min(0).max(100).default(0), discountCents: z.number().int().min(0).max(1_000_000_000).default(0), items: z.array(itemBody).max(100).default([]),
    });
    app.get('/invoicing/templates', async () => db.select().from(invoiceTemplates).orderBy(asc(invoiceTemplates.position), asc(invoiceTemplates.name)));
    app.post('/invoicing/templates', chefOnly, async (req, reply) => {
      const [t] = await db.insert(invoiceTemplates).values(templateBody.parse(req.body)).returning();
      return reply.code(201).send(t);
    });
    app.patch('/invoicing/templates/:id', chefOnly, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const [t] = await db.update(invoiceTemplates).set(templateBody.partial().parse(req.body)).where(eq(invoiceTemplates.id, id)).returning();
      if (!t) throw new HttpError(404, 'Vorlage nicht gefunden');
      return t;
    });
    app.delete('/invoicing/templates/:id', chefOnly, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const gone = await db.delete(invoiceTemplates).where(eq(invoiceTemplates.id, id)).returning({ id: invoiceTemplates.id });
      if (!gone.length) throw new HttpError(404, 'Vorlage nicht gefunden');
      return { ok: true };
    });
    /** Vorlage aus einer vorhandenen Rechnung (Texte und Positionen) */
    app.post('/invoicing/templates/from-invoice/:id', chefOnly, async (req, reply) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { name, description } = z.object({ name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(100), description: txt(300) }).parse(req.body ?? {});
      const { inv, items } = await loadInvoice(id);
      const [t] = await db.insert(invoiceTemplates).values({
        name, description, title: inv.title, intro: inv.intro, outro: inv.outro, discountPct: inv.discountPct, discountCents: inv.discountCents,
        items: items.map((i) => ({ serviceId: i.serviceId, title: i.title, description: i.description, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate, stbvv: i.stbvv, priceOverride: false })),
      }).returning();
      return reply.code(201).send(t);
    });

    /** Entwurf anlegen (ohne Angaben: mit den Standardwerten aus den Einstellungen) */
    app.post('/invoicing/invoices', async (req, reply) => {
      await requireReadySettings();
      const settings = await getInvoiceSettings(db);
      const { templateId, ...raw } = (req.body ?? {}) as Record<string, unknown>;
      const issue = typeof raw.issueDate === 'string' ? raw.issueDate : today();
      const tpl = typeof templateId === 'string' ? (await db.select().from(invoiceTemplates).where(eq(invoiceTemplates.id, templateId)))[0] : undefined;
      if (typeof templateId === 'string' && !tpl) throw new HttpError(404, 'Vorlage nicht gefunden');
      const fromTpl = tpl ? { title: tpl.title || settings.defaults.title, intro: tpl.intro || settings.defaults.intro, outro: tpl.outro || settings.defaults.outro, discountPct: tpl.discountPct, discountCents: tpl.discountCents, items: tpl.items } : {};
      const body = invoiceBody.parse({ title: settings.defaults.title, intro: settings.defaults.intro, outro: settings.defaults.outro, ...fromTpl, smallBusiness: settings.defaults.smallBusiness, dueDate: addDays(issue, settings.defaults.paymentDays), ...raw, issueDate: issue });
      const customer = body.customerId ? (await db.select().from(invoiceCustomers).where(eq(invoiceCustomers.id, body.customerId)))[0] : undefined;
      if (body.customerId && !customer) throw new HttpError(404, 'Kunde nicht gefunden');
      if (customer) { const m = missingCustomer(customer); if (m.length) throw new HttpError(400, `Rechnung an „${customer.name}“ nicht möglich: Beim Kunden fehlen Angaben für die E-Rechnung: ${m.join(', ')}. Bitte zuerst beim Kunden ergänzen.`, 'customer_incomplete'); }
      const { rows, totals } = prepareItems(body.items, body.smallBusiness, (await getActive(db)).tables, { pct: body.discountPct, cents: body.discountCents });
      const id = await db.transaction(async (tx) => {
        const [inv] = await tx.insert(invoices).values({ customerId: customer?.id ?? null, customer: customer ? customerSnap(customer) : { name: '' }, issueDate: body.issueDate, serviceFrom: body.serviceFrom ?? null, serviceTo: body.serviceTo ?? null, dueDate: body.dueDate ?? null, title: body.title, reference: body.reference, intro: body.intro, outro: body.outro, smallBusiness: body.smallBusiness, discountPct: body.discountPct, discountCents: body.discountCents, discountAmountCents: totals.discountAmountCents, netCents: totals.netCents, taxCents: totals.taxCents, grossCents: totals.grossCents, taxBreakdown: totals.breakdown, createdBy: req.user!.id }).returning({ id: invoices.id });
        if (rows.length) await tx.insert(invoiceItems).values(rows.map((r) => ({ ...r, invoiceId: inv!.id })));
        return inv!.id;
      });
      const { inv, items } = await loadInvoice(id);
      await logEvent(db, id, req.user ?? undefined, 'created');
      return reply.code(201).send(await viewFor(req, inv, items));
    });

    /** Entwurf speichern (vollständig ersetzen); abgeschlossene Rechnungen sind unveränderlich */
    app.put('/invoicing/invoices/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv: cur } = await loadInvoice(id);
      if (cur.status !== 'draft' && cur.status !== 'review') throw new HttpError(409, 'Freigegebene Rechnungen lassen sich nicht mehr ändern.', 'conflict');
      if (!capsFor(req, cur, false).edit) throw new HttpError(403, cur.status === 'review' ? 'Die Rechnung liegt zur Freigabe vor. Nur Freigeber können sie ändern – oder zuerst zurückziehen.' : 'Du kannst nur deine eigenen Entwürfe bearbeiten.', 'forbidden');
      const body = invoiceBody.parse(req.body);
      const customer = body.customerId ? (await db.select().from(invoiceCustomers).where(eq(invoiceCustomers.id, body.customerId)))[0] : undefined;
      if (body.customerId && !customer) throw new HttpError(404, 'Kunde nicht gefunden');
      if (customer) { const m = missingCustomer(customer); if (m.length) throw new HttpError(400, `Rechnung an „${customer.name}“ nicht möglich: Beim Kunden fehlen Angaben für die E-Rechnung: ${m.join(', ')}. Bitte zuerst beim Kunden ergänzen.`, 'customer_incomplete'); }
      const sb = (await getInvoiceSettings(db)).defaults.smallBusiness;
      const { rows, totals } = prepareItems(body.items, sb, (await getActive(db)).tables, { pct: body.discountPct, cents: body.discountCents });
      await db.transaction(async (tx) => {
        await tx.update(invoices).set({ customerId: customer?.id ?? null, customer: customer ? customerSnap(customer) : { name: '' }, issueDate: body.issueDate, serviceFrom: body.serviceFrom ?? null, serviceTo: body.serviceTo ?? null, dueDate: body.dueDate ?? null, title: body.title, reference: body.reference, intro: body.intro, outro: body.outro, smallBusiness: sb, discountPct: body.discountPct, discountCents: body.discountCents, discountAmountCents: totals.discountAmountCents, netCents: totals.netCents, taxCents: totals.taxCents, grossCents: totals.grossCents, taxBreakdown: totals.breakdown, updatedAt: new Date() }).where(eq(invoices.id, id));
        await tx.delete(invoiceItems).where(eq(invoiceItems.invoiceId, id));
        if (rows.length) await tx.insert(invoiceItems).values(rows.map((r) => ({ ...r, invoiceId: id })));
      });
      const { inv, items } = await loadInvoice(id);
      return viewFor(req, inv, items);
    });
    app.delete('/invoicing/invoices/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv } = await loadInvoice(id);
      if (inv.status !== 'draft') throw new HttpError(409, 'Nur Entwürfe lassen sich löschen. Eine freigegebene Rechnung kann storniert werden.', 'conflict');
      if (!capsFor(req, inv, false).delete) throw new HttpError(403, 'Du kannst nur deine eigenen Entwürfe löschen.', 'forbidden');
      await db.delete(invoices).where(eq(invoices.id, id));
      return { ok: true };
    });

    /** Abschließen: lückenlose Rechnungsnummer vergeben, Absenderdaten festhalten, Rechnung ist danach unveränderlich */
    app.post('/invoicing/invoices/:id/finalize', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const pre = (await loadInvoice(id)).inv;
      if (!isApprover(req)) throw new HttpError(403, 'Rechnungen dürfen nur Personen mit dem Recht „Rechnungen: freigeben“ abschließen. Bitte zur Freigabe abgeben.', 'forbidden');
      if (pre.status !== 'draft' && pre.status !== 'review') throw new HttpError(409, 'Die Rechnung ist schon freigegeben.', 'conflict');
      const wf = (await getInvoiceSettings(db)).workflow;
      if (wf.fourEyes && (pre.status === 'review' ? pre.submittedBy : pre.createdBy) === req.user!.id) throw new HttpError(403, 'Vier-Augen-Prinzip: Du kannst deine eigene Rechnung nicht selbst freigeben. Bitte gib sie zur Freigabe an eine andere Person ab.', 'forbidden');
      await db.transaction(async (tx) => {
        const [cur] = await tx.select().from(invoices).where(eq(invoices.id, id)).for('update');
        if (!cur) throw new HttpError(404, 'Rechnung nicht gefunden');
        if (cur.status !== 'draft' && cur.status !== 'review') throw new HttpError(409, 'Die Rechnung ist schon abgeschlossen.', 'conflict');
        const items = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id));
        const [row] = await tx.select().from(invoiceSettings).where(eq(invoiceSettings.id, 1)).for('update');
        const settings = settingsSchema.parse(row?.data ?? {});
        const customerNow = await assertIssuable(tx, cur, items, settings);
        if (cur.smallBusiness !== settings.defaults.smallBusiness) {
          const t = invoiceTotals(items, settings.defaults.smallBusiness, { pct: cur.discountPct, cents: cur.discountCents });
          await tx.update(invoices).set({ smallBusiness: settings.defaults.smallBusiness, discountAmountCents: t.discountAmountCents, netCents: t.netCents, taxCents: t.taxCents, grossCents: t.grossCents, taxBreakdown: t.breakdown }).where(eq(invoices.id, id));
        }
        const key = counterKey(settings.numbering.pattern, cur.issueDate);
        const counter = (settings.numbering.counters[key] ?? 0) + 1;
        settings.numbering.counters[key] = counter;
        const number = formatNumber(settings.numbering.pattern, counter, cur.issueDate);
        await tx.insert(invoiceSettings).values({ id: 1, data: settings }).onConflictDoUpdate({ target: invoiceSettings.id, set: { data: settings, updatedAt: new Date() } });
        const [fresh] = await tx.select().from(invoices).where(eq(invoices.id, id));
        const seller = { company: settings.company, bank: settings.bank };
        const doc: PdfInvoice & { number: string } = {
          number, status: 'open', title: fresh!.title, reference: fresh!.reference, intro: fresh!.intro, outro: fresh!.outro, issueDate: fresh!.issueDate, serviceFrom: fresh!.serviceFrom, serviceTo: fresh!.serviceTo,
          dueDate: fresh!.dueDate ?? addDays(fresh!.issueDate, settings.defaults.paymentDays), smallBusiness: fresh!.smallBusiness, customer: customerNow as PdfInvoice['customer'],
          items: items.map((i) => ({ title: i.title, description: i.description, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate, netCents: i.netCents, stbvv: i.stbvv as PdfInvoice['items'][number]['stbvv'] })),
          totals: { subtotalCents: fresh!.netCents + fresh!.discountAmountCents, discountAmountCents: fresh!.discountAmountCents, discountPct: fresh!.discountPct, netCents: fresh!.netCents, taxCents: fresh!.taxCents, grossCents: fresh!.grossCents, breakdown: fresh!.taxBreakdown as PdfInvoice['totals']['breakdown'] },
        };
        const input = { settings: seller, invoice: doc, customerExtra: { email: customerNow.email, leitwegId: customerNow.leitwegId, vatId: customerNow.vatId } };
        const probs = einvoiceProblems(input, 'zugferd');
        if (probs.length) throw new HttpError(400, `Für die E-Rechnung fehlen Angaben: ${probs.join(', ')}.`, 'validation');
        const xmlZugferd = buildEInvoiceXml(input, 'zugferd');
        const xmlXrechnung = einvoiceProblems(input, 'xrechnung').length ? null : buildEInvoiceXml(input, 'xrechnung');
        await tx.update(invoices).set({ number, status: 'open', customer: customerNow, seller, dueDate: doc.dueDate, xmlZugferd, xmlXrechnung, approvedAt: new Date(), approvedBy: req.user!.id, updatedAt: new Date() }).where(eq(invoices.id, id));
        await archivePdf(tx, id, settings);
        await logEvent(tx, id, req.user ?? undefined, 'approved', `Rechnungsnummer ${number}`);
      });
      const { inv, items } = await loadInvoice(id);
      if (inv.createdBy && inv.createdBy !== req.user!.id) await notify(req, 'approved', inv, (await usersWith('invoices')).filter((u) => u.id === inv.createdBy));
      return viewFor(req, inv, items);
    });
    app.post('/invoicing/invoices/:id/paid', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z.object({ paid: z.boolean().default(true), paidAt: dateStr.optional() }).parse(req.body ?? {});
      const { inv } = await loadInvoice(id);
      if (!isSender(req)) throw new HttpError(403, 'Zahlungseingänge buchen darf nur, wer das Recht „Rechnungen: versenden“ hat.', 'forbidden');
      if (inv.status !== 'open' && inv.status !== 'paid') throw new HttpError(409, 'Nur freigegebene Rechnungen lassen sich als bezahlt markieren.', 'conflict');
      const paidAt = body.paid ? (body.paidAt ?? today()) : null;
      if (paidAt && paidAt > today()) throw new HttpError(422, 'Das Zahlungsdatum darf nicht in der Zukunft liegen.', 'unprocessable');
      if (paidAt && paidAt < inv.issueDate) throw new HttpError(422, 'Das Zahlungsdatum liegt vor dem Rechnungsdatum.', 'unprocessable');
      await db.update(invoices).set({ status: body.paid ? 'paid' : 'open', paidAt, updatedAt: new Date() }).where(eq(invoices.id, id));
      await logEvent(db, id, req.user ?? undefined, body.paid ? 'paid' : 'reopened', paidAt ? `Zahlungseingang am ${paidAt.slice(8, 10)}.${paidAt.slice(5, 7)}.${paidAt.slice(0, 4)}` : '');
      const r = await loadInvoice(id);
      return viewFor(req, r.inv, r.items);
    });
    /** Stornieren: erzeugt eine Stornorechnung (eigene Nummer, negative Beträge, Bezug zur Originalrechnung, E-Rechnung als Gutschrift) */
    app.post('/invoicing/invoices/:id/cancel', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv } = await loadInvoice(id);
      if (!isApprover(req)) throw new HttpError(403, 'Stornieren darf nur, wer das Recht „Rechnungen: freigeben“ hat.', 'forbidden');
      if (inv.kind === 'storno') throw new HttpError(409, 'Eine Stornorechnung lässt sich nicht erneut stornieren.', 'conflict');
      if (inv.status !== 'open') throw new HttpError(409, 'Nur offene Rechnungen lassen sich stornieren. Bezahlte Rechnungen bitte zuerst als „nicht bezahlt“ markieren.', 'conflict');
      const note = String((req.body as { note?: string } | undefined)?.note ?? '').slice(0, 500);
      const stornoId = await db.transaction(async (tx) => {
        const [cur] = await tx.select().from(invoices).where(eq(invoices.id, id)).for('update');
        if (!cur || cur.status !== 'open') throw new HttpError(409, 'Nur offene Rechnungen lassen sich stornieren.', 'conflict');
        const items = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.position));
        const [row] = await tx.select().from(invoiceSettings).where(eq(invoiceSettings.id, 1)).for('update');
        const settings = settingsSchema.parse(row?.data ?? {});
        const issue = today();
        const key = counterKey(settings.numbering.pattern, issue);
        const counter = (settings.numbering.counters[key] ?? 0) + 1;
        settings.numbering.counters[key] = counter;
        const number = formatNumber(settings.numbering.pattern, counter, issue);
        await tx.insert(invoiceSettings).values({ id: 1, data: settings }).onConflictDoUpdate({ target: invoiceSettings.id, set: { data: settings, updatedAt: new Date() } });
        const de = (d: string) => d.split('-').reverse().join('.');
        const neg = (n: unknown) => (typeof n === 'number' ? -n : n);
        const [st] = await tx.insert(invoices).values({
          kind: 'storno', cancelsId: cur.id, number, status: 'cancelled', customerId: cur.customerId, customer: cur.customer, seller: cur.seller, issueDate: issue, serviceFrom: cur.serviceFrom, serviceTo: cur.serviceTo, dueDate: null,
          title: 'Stornorechnung', reference: cur.reference, smallBusiness: cur.smallBusiness,
          intro: `Hiermit stornieren wir unsere Rechnung ${cur.number} vom ${de(cur.issueDate)}.${note ? ` Grund: ${note}` : ''}`,
          outro: 'Der Betrag wird Ihnen gutgeschrieben bzw. mit offenen Forderungen verrechnet. Bitte überweisen Sie nichts zur stornierten Rechnung.',
          discountPct: cur.discountPct, discountCents: cur.discountCents, discountAmountCents: -cur.discountAmountCents, netCents: -cur.netCents, taxCents: -cur.taxCents, grossCents: -cur.grossCents,
          taxBreakdown: (cur.taxBreakdown as Record<string, unknown>[]).map((l) => ({ ...l, netCents: neg(l.netCents), taxCents: neg(l.taxCents), ...(l.discountCents != null ? { discountCents: neg(l.discountCents) } : {}) })),
          createdBy: req.user!.id, approvedAt: new Date(), approvedBy: req.user!.id,
        }).returning();
        await tx.insert(invoiceItems).values(items.map(({ id: _i, invoiceId: _v, ...r }) => ({ ...r, invoiceId: st!.id, quantity: -r.quantity, netCents: -r.netCents })));
        // E-Rechnung als Gutschrift (TypeCode 381) mit Verweis auf die Originalrechnung
        const { doc } = await docFor(st!, items.map((r) => ({ ...r, quantity: -r.quantity, netCents: -r.netCents })), { settings, storno: { number: cur.number!, date: cur.issueDate } });
        const cust = cur.customer as { email?: string; leitwegId?: string; vatId?: string };
        const input = { settings: { company: settings.company, bank: settings.bank }, invoice: { ...doc, number } as PdfInvoice & { number: string }, customerExtra: { email: cust.email, leitwegId: cust.leitwegId, vatId: cust.vatId } };
        const xmlZugferd = einvoiceProblems(input, 'zugferd').length ? null : buildEInvoiceXml(input, 'zugferd');
        const xmlXrechnung = einvoiceProblems(input, 'xrechnung').length ? null : buildEInvoiceXml(input, 'xrechnung');
        await tx.update(invoices).set({ xmlZugferd, xmlXrechnung }).where(eq(invoices.id, st!.id));
        await tx.update(invoices).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(invoices.id, id));
        await archivePdf(tx, st!.id, settings);
        await logEvent(tx, id, req.user ?? undefined, 'cancelled', `Stornorechnung ${number}${note ? ` – ${note}` : ''}`);
        await logEvent(tx, st!.id, req.user ?? undefined, 'created', `Storno zu Rechnung ${cur.number}`);
        return st!.id;
      });
      void stornoId;
      const r = await loadInvoice(id);
      return viewFor(req, r.inv, r.items);
    });
    app.post('/invoicing/invoices/:id/duplicate', async (req, reply) => {
      await requireReadySettings();
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv, items } = await loadInvoice(id);
      if (inv.kind === 'storno') throw new HttpError(409, 'Eine Stornorechnung lässt sich nicht kopieren.', 'conflict');
      const settings = await getInvoiceSettings(db);
      const issue = today();
      const nid = await db.transaction(async (tx) => {
        const [n] = await tx.insert(invoices).values({ customerId: inv.customerId, customer: inv.customer, issueDate: issue, dueDate: addDays(issue, settings.defaults.paymentDays), title: inv.title, reference: inv.reference, intro: inv.intro, outro: inv.outro, smallBusiness: inv.smallBusiness, discountPct: inv.discountPct, discountCents: inv.discountCents, discountAmountCents: inv.discountAmountCents, netCents: inv.netCents, taxCents: inv.taxCents, grossCents: inv.grossCents, taxBreakdown: inv.taxBreakdown, createdBy: req.user!.id }).returning({ id: invoices.id });
        if (items.length) await tx.insert(invoiceItems).values(items.map(({ id: _i, invoiceId: _v, ...r }) => ({ ...r, invoiceId: n!.id })));
        return n!.id;
      });
      const r = await loadInvoice(nid);
      await logEvent(db, nid, req.user ?? undefined, 'created', `Kopie von ${inv.number ?? 'Entwurf'}`);
      return reply.code(201).send(await viewFor(req, r.inv, r.items));
    });
    app.get('/invoicing/invoices/:id/pdf', async (req, reply) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv, items } = await loadInvoice(id);
      const pdf = inv.status === 'draft' || inv.status === 'review' ? await pdfFor(inv, items) : await storedPdf(inv);
      const name = (inv.number ?? 'Entwurf').replace(/[^\w.-]+/g, '_');
      return reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="${inv.kind === 'storno' ? 'Storno' : 'Rechnung'}_${name}.pdf"`).send(pdf);
    });
    /* ------------------------------------------------ Freigabe-Ablauf */
    /** Zur Freigabe abgeben (Entwurf → „Zur Freigabe“): prüft, dass alle Angaben vollständig sind, und benachrichtigt die Freigeber */
    app.post('/invoicing/invoices/:id/submit', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { note } = z.object({ note: z.string().max(3000).default('') }).parse(req.body ?? {});
      const { inv, items } = await loadInvoice(id);
      if (!capsFor(req, inv, false).submit) throw new HttpError(inv.status === 'draft' ? 403 : 409, inv.status === 'draft' ? 'Du kannst nur deine eigenen Entwürfe abgeben.' : 'Die Rechnung ist schon abgegeben oder freigegeben.', inv.status === 'draft' ? 'forbidden' : 'conflict');
      await assertIssuable(db, inv, items, await getInvoiceSettings(db));
      await db.update(invoices).set({ status: 'review', submittedAt: new Date(), submittedBy: req.user!.id, updatedAt: new Date() }).where(eq(invoices.id, id));
      await logEvent(db, id, req.user ?? undefined, 'submitted', note);
      const r = await loadInvoice(id);
      await notify(req, 'submitted', r.inv, await usersWith('invoices_approve', req.user!.id), note || undefined);
      return viewFor(req, r.inv, r.items);
    });
    /** Zurückziehen (nimmt die Rechnung zurück in den Entwurf, solange sie noch nicht freigegeben ist) */
    app.post('/invoicing/invoices/:id/withdraw', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv } = await loadInvoice(id);
      if (!capsFor(req, inv, false).withdraw) throw new HttpError(409, 'Zurückziehen geht nur bei Rechnungen, die zur Freigabe vorliegen (und nur für die Person, die sie abgegeben hat, oder Freigeber).', 'conflict');
      await db.update(invoices).set({ status: 'draft', submittedAt: null, submittedBy: null, updatedAt: new Date() }).where(eq(invoices.id, id));
      await logEvent(db, id, req.user ?? undefined, 'withdrawn');
      const r = await loadInvoice(id);
      return viewFor(req, r.inv, r.items);
    });
    /** Mit Kommentar an den Ersteller zurückgeben */
    app.post('/invoicing/invoices/:id/return', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { comment } = z.object({ comment: z.string().trim().min(1, 'Bitte einen Kommentar angeben, damit klar ist, was zu ändern ist.').max(3000) }).parse(req.body ?? {});
      const { inv } = await loadInvoice(id);
      if (!capsFor(req, inv, false).returnBack) throw new HttpError(inv.status === 'review' ? 403 : 409, inv.status === 'review' ? 'Zurückgeben darf nur, wer das Recht „Rechnungen: freigeben“ hat.' : 'Nur Rechnungen, die zur Freigabe vorliegen, lassen sich zurückgeben.', inv.status === 'review' ? 'forbidden' : 'conflict');
      await db.update(invoices).set({ status: 'draft', submittedAt: null, updatedAt: new Date() }).where(eq(invoices.id, id));
      await logEvent(db, id, req.user ?? undefined, 'returned', comment);
      const r = await loadInvoice(id);
      const to = r.inv.submittedBy ?? r.inv.createdBy;
      if (to && to !== req.user!.id) await notify(req, 'returned', r.inv, (await usersWith('invoices')).filter((u) => u.id === to), comment);
      return viewFor(req, r.inv, r.items);
    });
    /** Kommentar zur Rechnung (in jedem Status) */
    app.post('/invoicing/invoices/:id/comments', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { text } = z.object({ text: z.string().trim().min(1, 'Bitte einen Text eingeben.').max(3000) }).parse(req.body ?? {});
      const { inv, items } = await loadInvoice(id);
      await logEvent(db, id, req.user ?? undefined, 'comment', text);
      return viewFor(req, inv, items);
    });

    /* ------------------------------------------------ Versand */
    const needSender = (req: FastifyRequest) => { if (!isSender(req)) throw new HttpError(403, 'Versenden darf nur, wer das Recht „Rechnungen: versenden“ hat.', 'forbidden'); };
    /** Vorschlag für die E-Mail an den Kunden (aus der Vorlage in den Einstellungen) */
    app.get('/invoicing/invoices/:id/mail-draft', async (req) => {
      needSender(req);
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv } = await loadInvoice(id);
      if (inv.status !== 'open' && inv.status !== 'paid' && inv.kind !== 'storno') throw new HttpError(409, 'Nur freigegebene Rechnungen lassen sich versenden.', 'conflict');
      const settings = await getInvoiceSettings(db);
      const seller = (inv.seller as { company: InvoiceSettings['company'] } | null)?.company ?? settings.company;
      const cu = inv.customer as { email?: string; leitwegId?: string };
      return { to: cu.email ?? '', subject: fillMail(settings.workflow.mailSubject, inv, seller), body: fillMail(settings.workflow.mailBody, inv, seller), hasXrechnung: !!inv.xmlXrechnung, attachXmlDefault: !!cu.leitwegId, mailReady: await mailReady(db), sentAt: inv.sentAt, sentTo: inv.sentTo };
    });
    app.post('/invoicing/invoices/:id/send', async (req) => {
      needSender(req);
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z.object({ to: z.string().trim().email('Bitte eine gültige E-Mail-Adresse angeben.'), cc: z.array(z.string().trim().email()).max(5).default([]), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000), attachXml: z.boolean().default(false) }).parse(req.body ?? {});
      const { inv } = await loadInvoice(id);
      if (inv.status !== 'open' && inv.status !== 'paid' && inv.kind !== 'storno') throw new HttpError(409, 'Nur freigegebene Rechnungen lassen sich versenden.', 'conflict');
      if (!(await mailReady(db))) throw new HttpError(400, 'Der E-Mail-Versand ist nicht eingerichtet (Office 365 unter Einstellungen). Du kannst die Rechnung als PDF laden und „Als versendet markieren“.', 'validation');
      const pdf = await storedPdf(inv);
      const nm = (inv.number ?? 'Rechnung').replace(/[^\w.-]+/g, '_');
      const attachments = [{ name: `${inv.kind === 'storno' ? 'Storno' : 'Rechnung'}_${nm}.pdf`, contentType: 'application/pdf', contentBase64: pdf.toString('base64') }];
      if (body.attachXml && inv.xmlXrechnung) attachments.push({ name: `XRechnung_${nm}.xml`, contentType: 'application/xml', contentBase64: Buffer.from(inv.xmlXrechnung, 'utf8').toString('base64') });
      const company = (inv.seller as { company: InvoiceSettings['company'] } | null)?.company;
      try {
        await sendMailNow(db, customerInvoiceMail(body.to, body.subject, body.body, { cc: body.cc, replyTo: company?.email || undefined, attachments }));
      } catch (e) {
        const err = e as GraphError;
        throw new HttpError(502, `Die E-Mail konnte nicht gesendet werden: ${err.message}${err instanceof GraphError ? mailHint(err) : ''}`, 'upstream');
      }
      await db.update(invoices).set({ sentAt: new Date(), sentTo: body.to, updatedAt: new Date() }).where(eq(invoices.id, id));
      await logEvent(db, id, req.user ?? undefined, 'sent', `An ${body.to}${body.cc.length ? ` (Kopie: ${body.cc.join(', ')})` : ''}`);
      const r = await loadInvoice(id);
      return viewFor(req, r.inv, r.items);
    });
    /** Auf anderem Weg verschickt (Post, eigenes Postfach …) */
    app.post('/invoicing/invoices/:id/mark-sent', async (req) => {
      needSender(req);
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { note } = z.object({ note: z.string().max(500).default('') }).parse(req.body ?? {});
      const { inv } = await loadInvoice(id);
      if (inv.status !== 'open' && inv.status !== 'paid' && inv.kind !== 'storno') throw new HttpError(409, 'Nur freigegebene Rechnungen lassen sich als versendet markieren.', 'conflict');
      await db.update(invoices).set({ sentAt: new Date(), sentTo: '', updatedAt: new Date() }).where(eq(invoices.id, id));
      await logEvent(db, id, req.user ?? undefined, 'marked_sent', note);
      const r = await loadInvoice(id);
      return viewFor(req, r.inv, r.items);
    });

    app.get('/invoicing/invoices/:id/xrechnung', async (req, reply) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { inv } = await loadInvoice(id);
      if (!inv.xmlXrechnung) throw new HttpError(409, inv.status === 'draft' ? 'Die XRechnung entsteht erst beim Abschließen der Rechnung.' : 'Für diese Rechnung gibt es keine XRechnung (beim Abschließen fehlte z. B. die E-Mail-Adresse des Kunden).', 'conflict');
      const name = (inv.number ?? 'Rechnung').replace(/[^\w.-]+/g, '_');
      return reply.header('content-type', 'application/xml; charset=utf-8').header('content-disposition', `attachment; filename="XRechnung_${name}.xml"`).send(inv.xmlXrechnung);
    });
    void inArray; void ne;
  };
}
