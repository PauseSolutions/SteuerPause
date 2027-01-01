import { randomBytes } from 'node:crypto';

import { asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';

import type { FastifyInstance, FastifyRequest } from 'fastify';

import { z } from 'zod';

import type { Db } from '../db/index.js';

import { invoiceCustomers, invoiceEvents, invoiceReminders, invoiceItems, invoiceTemplates, invoicePdfs, invoices, invoiceSettings, signingCert, users } from '../db/schema.js';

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

import { counterKey, designSchema, formatNumber, getInvoiceSettings, hasMail, missingCustomer, missingSettings, saveInvoiceSettings, settingsSchema, type InvoiceSettings } from '../lib/invoiceSettings.js';

import { getActive } from '../lib/stbvvUpdate.js';

import { feeCents } from '../lib/stbvv.js';
import { assertPeriod, periodCount, periodSchema, periodUnitName } from '../lib/invoicePeriod.js';

import { config } from '../config.js';

import { registerCustomers } from './invoicingCustomers.js';

import { registerCatalog } from './invoicingCatalog.js';

import { registerDms } from './dms.js';
import { assertCustomerAccess, assertInvoiceAccess, visibleInvoices } from '../lib/clientAccess.js';

import { registerReminders, MAX_REMINDERS } from './invoicingReminders.js';

import { localDate } from '../lib/dates.js';

const uuid = z.string().uuid();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Datum als JJJJ-MM-TT');
const tableEnum = z.enum(['A', 'B', 'C']);
const txt = (max = 300) => z.string().max(max).default('');
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const stbvvItem = z.object({ table: tableEnum, value: z.number().min(0).max(1e12), tenth: z.number().min(0).max(100), base: z.union([z.literal(10), z.literal(20)]).default(10), paragraph: txt(100), valueLabel: txt(200) });
const itemBody = z.object({
  serviceId: uuid.nullish(), title: z.string().trim().min(1, 'Jede Position braucht eine Bezeichnung').max(300), description: txt(3000),
  quantity: z.number().min(0).max(1e9).default(1), unit: txt(30).default('Stk.'), unitPriceCents: z.number().int().min(-1_000_000_000).max(1_000_000_000).default(0),
  discountPct: z.number().min(0).max(100).default(0), taxRate: z.number().min(0).max(100).default(19),
  stbvv: stbvvItem.nullish(), priceOverride: z.boolean().default(false), period: periodSchema.nullish(),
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
      let unit = it.unit;
      if (it.period && !it.stbvv) { // Leistungszeitraum: Menge = Anzahl der Monate/Jahre
        const bad = assertPeriod(it.period);
        if (bad) throw new HttpError(400, `Position ${i + 1}: ${bad}`, 'validation');
        quantity = periodCount(it.period); unit = periodUnitName(it.period);
      }
      const row = { position: i, serviceId: it.serviceId ?? null, title: it.title, description: it.description, quantity, unit, unitPriceCents, discountPct: it.discountPct, taxRate: it.taxRate, stbvv: it.stbvv ?? null, period: it.stbvv ? null : it.period ?? null };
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
    delivery: hasMail(inv.customer as { email?: string }) ? 'email' : 'print', xmlAvailable: !!inv.xmlZugferd, xrechnungAvailable: !!inv.xmlXrechnung, discountPct: inv.discountPct, discountCents: inv.discountCents, discountAmountCents: inv.discountAmountCents, subtotalCents: inv.netCents + inv.discountAmountCents, netCents: inv.netCents, taxCents: inv.taxCents, grossCents: inv.grossCents, taxBreakdown: inv.taxBreakdown, paidAt: inv.paidAt, createdAt: inv.createdAt, updatedAt: inv.updatedAt,
    items: items.map((i) => ({ id: i.id, serviceId: i.serviceId, title: i.title, description: i.description, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate, netCents: i.netCents, stbvv: i.stbvv, period: i.period })),
  });

  async function docFor(inv: typeof invoices.$inferSelect, items: (typeof invoiceItems.$inferSelect)[], opts: { settings?: InvoiceSettings; storno?: { number: string; date: string; sha?: string | null } | null } = {}) {
    const settings = opts.settings ?? await getInvoiceSettings(db);
    const seller = inv.seller as { company: InvoiceSettings['company']; bank: InvoiceSettings['bank'] } | null;
    const s: InvoiceSettings = seller ? { ...settings, company: seller.company, bank: seller.bank } : settings;
    const doc: PdfInvoice = {
      number: inv.number, status: inv.status, storno: opts.storno ?? null, title: inv.title, reference: inv.reference, intro: inv.intro, outro: inv.outro, issueDate: inv.issueDate, serviceFrom: inv.serviceFrom,
      serviceTo: inv.serviceTo, dueDate: inv.dueDate, smallBusiness: inv.smallBusiness, customer: inv.customer as PdfInvoice['customer'],
      items: items.map((i) => ({ title: i.title, description: i.description, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate, netCents: i.netCents, stbvv: i.stbvv as PdfInvoice['items'][number]['stbvv'], period: i.period as PdfInvoice['items'][number]['period'] })),
      totals: { subtotalCents: inv.netCents + inv.discountAmountCents, discountAmountCents: inv.discountAmountCents, discountPct: inv.discountPct, netCents: inv.netCents, taxCents: inv.taxCents, grossCents: inv.grossCents, breakdown: inv.taxBreakdown as PdfInvoice['totals']['breakdown'] },
    };
    return { s, doc };
  }
  async function pdfFor(inv: typeof invoices.$inferSelect, items: (typeof invoiceItems.$inferSelect)[], opts: { settings?: InvoiceSettings; storno?: { number: string; date: string; sha?: string | null } | null } = {}) {
    const { s, doc } = await docFor(inv, items, opts);
    return renderInvoicePdf(s, doc, undefined, inv.status !== 'draft' ? inv.xmlZugferd ?? undefined : undefined);
  }

  type ArchiveExec = Pick<Db, 'select' | 'insert' | 'update'>;
  /** Das fertige PDF (bei vorhandenem Zertifikat signiert) unveränderlich ablegen: Prüfsumme (SHA-256) und Verkettung mit der vorherigen Rechnung */
  async function archivePdf(exec: ArchiveExec, id: string, settings: InvoiceSettings) {
    const [inv] = await exec.select().from(invoices).where(eq(invoices.id, id));
    if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
    const items = await exec.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, id)).orderBy(asc(invoiceItems.position));
    let ref: { number: string; date: string; sha?: string | null } | null = null;
    if (inv.cancelsId) { const [o] = await exec.select({ number: invoices.number, date: invoices.issueDate, sha: invoices.pdfSha256 }).from(invoices).where(eq(invoices.id, inv.cancelsId)); if (o?.number) ref = { number: o.number, date: o.date, sha: o.sha }; }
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
  /** Festgeschriebenes PDF: wird nie neu erzeugt, nur aus dem Archiv geliefert (neu gerendert werden nur Entwürfe als Vorschau) */
  async function storedPdf(inv: typeof invoices.$inferSelect): Promise<Buffer> {
    const [row] = await db.select().from(invoicePdfs).where(eq(invoicePdfs.invoiceId, inv.id));
    if (!row) throw new HttpError(409, 'Zu dieser Rechnung gibt es kein festgeschriebenes PDF im Archiv. Festgeschriebene PDFs werden aus Prinzip nicht neu erzeugt.', 'conflict');
    return row.data;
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
      remind: sender && inv.kind === 'invoice' && inv.status === 'open',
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
      reminders: (await db.select().from(invoiceReminders).where(eq(invoiceReminders.invoiceId, inv.id)).orderBy(asc(invoiceReminders.level))).map((r) => ({ id: r.id, level: r.level, issueDate: r.issueDate, dueDate: r.dueDate, feeCents: r.feeCents, interestCents: r.interestCents, sentAt: r.sentAt, sentTo: r.sentTo })),
      maxReminders: MAX_REMINDERS,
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

  /** Kunde ohne E-Mail-Adresse: Mail an das Druck-Postfach – „Bitte ausdrucken und verschicken“ mit Anschrift, PDF im Anhang */
  const printDraft = (inv: typeof invoices.$inferSelect) => {
    const c = inv.customer as { name?: string; contact?: string; street?: string; zip?: string; city?: string; country?: string };
    const betrag = `${(inv.grossCents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })} €`;
    const anschrift = [c.name, c.contact, c.street, [c.zip, c.city].filter(Boolean).join(' '), c.country && c.country !== 'Deutschland' ? c.country : ''].filter((x) => x && x.trim()).join('\n');
    return {
      subject: `Bitte ausdrucken und verschicken: Rechnung ${inv.number ?? ''} – ${c.name ?? ''}`.slice(0, 200),
      body: `Bitte ausdrucken und verschicken.\n\nRechnung ${inv.number ?? ''} vom ${inv.issueDate.split('-').reverse().join('.')} über ${betrag}.\nDer Kunde hat keine E-Mail-Adresse, die Rechnung geht deshalb per Post.\n\nAnschrift:\n${anschrift}\n\nDas PDF ist angehängt.`,
    };
  };

  /** Nach dem Freigeben: Kunde ohne E-Mail → PDF automatisch ans Druck-Postfach (Fehler stoppen die Freigabe nicht, stehen aber im Verlauf) */
  async function autoPrint(req: FastifyRequest, inv: typeof invoices.$inferSelect) {
    const settings = await getInvoiceSettings(db);
    if (!settings.workflow.autoPrintMail || hasMail(inv.customer as { email?: string })) return;
    const to = settings.workflow.printMail.trim();
    const who = req.user ?? undefined;
    if (!to) { await logEvent(db, inv.id, who, 'comment', 'Papierrechnung: nicht automatisch gesendet – es ist keine „E-Mail-Adresse zum Ausdrucken“ eingetragen.'); return; }
    if (!(await mailReady(db))) { await logEvent(db, inv.id, who, 'comment', 'Papierrechnung: nicht automatisch gesendet – der E-Mail-Versand (Office 365) ist nicht eingerichtet. Bitte PDF ausdrucken oder später „Senden“.'); return; }
    try {
      const d = printDraft(inv);
      const pdf = await storedPdf(inv);
      const nm = (inv.number ?? 'Rechnung').replace(/[^\w.-]+/g, '_');
      const company = (inv.seller as { company: InvoiceSettings['company'] } | null)?.company;
      await sendMailNow(db, customerInvoiceMail(to, d.subject, d.body, { bcc: settings.workflow.bccMail, replyTo: company?.email || undefined, attachments: [{ name: `Rechnung_${nm}.pdf`, contentType: 'application/pdf', contentBase64: pdf.toString('base64') }] }));
      await db.update(invoices).set({ sentAt: new Date(), sentTo: to, updatedAt: new Date() }).where(eq(invoices.id, inv.id));
      await logEvent(db, inv.id, who, 'sent', `Automatisch zum Ausdrucken an ${to}`);
    } catch (e) {
      req.log.warn({ err: e }, 'automatischer Druck-Versand fehlgeschlagen');
      await logEvent(db, inv.id, who, 'comment', `Papierrechnung: automatischer Versand an ${to} fehlgeschlagen (${(e as Error).message}). Bitte über „Senden“ erneut versuchen.`);
    }
  }

  /** Alles, was eine Rechnung zum Abgeben/Freigeben braucht: Pflichtangaben der Einstellungen, Kundenanschrift, Positionen – gibt den aktuellen Kundenstand zurück */
  async function assertIssuable(exec: Pick<Db, 'select'>, cur: typeof invoices.$inferSelect, items: (typeof invoiceItems.$inferSelect)[], settings: InvoiceSettings) {
    if (!(cur.customer as { name?: string }).name) throw new HttpError(400, 'Bitte zuerst einen Kunden auswählen.', 'validation');
    if (!items.length) throw new HttpError(400, 'Bitte mindestens eine Position anlegen.', 'validation');
    const miss = missingSettings(settings);
    if (miss.length) throw new HttpError(400, `Bitte zuerst unter Einstellungen → Rechnungen ergänzen: ${miss.join(', ')}.`, 'validation');
    // Kundendaten aktuell übernehmen (der Kunde kann seit dem Speichern ergänzt worden sein)
    const [cust] = cur.customerId ? await exec.select().from(invoiceCustomers).where(eq(invoiceCustomers.id, cur.customerId)) : [];
    const customerNow = cust ? customerSnap(cust) : (cur.customer as ReturnType<typeof customerSnap>);
    const missC = missingCustomer(customerNow, settings.workflow.eInvoice);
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
    // Rechnungen an Mandanten, die für die Rolle gesperrt sind (Rechteverwaltung), sind weder sichtbar noch bearbeitbar – egal über welchen Pfad
    app.addHook('preHandler', async (req) => {
      const route = req.routeOptions.url ?? '';
      const p = (req.params ?? {}) as { id?: string; type?: string };
      if (!req.user || !p.id || !z.string().uuid().safeParse(p.id).success) return; // ungültige Ids meldet die Route selbst (400)
      if (route.includes('/invoicing/invoices/:id') || route.includes('/invoicing/templates/from-invoice/:id')) await assertInvoiceAccess(db, req.user, p.id);
      else if (route.includes('/dms/documents/:type/:id') && p.type === 'invoice') await assertInvoiceAccess(db, req.user, p.id);
      else if (route.includes('/dms/documents/:type/:id') && p.type === 'reminder') {
        const [r] = await db.select({ invoiceId: invoiceReminders.invoiceId }).from(invoiceReminders).where(eq(invoiceReminders.id, p.id));
        if (r) await assertInvoiceAccess(db, req.user, r.invoiceId);
      }
    });
    const chefOnly = { preHandler: requireRole('chef') };
    registerCustomers(app, db);
    registerCatalog(app, db, chefOnly);
    registerReminders(app, db);
    registerDms(app, db);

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

    /* ------------------------------------------------ Rechnungen */
    app.get('/invoicing/summary', async (req) => {
      const t = today();
      const all = await db.select({ status: invoices.status, gross: invoices.grossCents, net: invoices.netCents, due: invoices.dueDate, issue: invoices.issueDate, paidAt: invoices.paidAt }).from(invoices).where(visibleInvoices(req.user!.role === 'chef' ? 'chef' : 'ma'));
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
      const rows = await db.select().from(invoices).where(visibleInvoices(req.user!.role === 'chef' ? 'chef' : 'ma')).orderBy(desc(invoices.issueDate), desc(invoices.createdAt)).limit(1000);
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
        items: items.map((i) => ({ serviceId: i.serviceId, title: i.title, description: i.description, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate, stbvv: i.stbvv, priceOverride: false, period: i.period })),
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
      if (body.customerId) await assertCustomerAccess(db, req.user!, body.customerId);
      if (customer) { const m = missingCustomer(customer, (await getInvoiceSettings(db)).workflow.eInvoice); if (m.length) throw new HttpError(400, `Rechnung an „${customer.name}“ nicht möglich: Beim Kunden fehlen Angaben für die E-Rechnung: ${m.join(', ')}. Bitte zuerst beim Kunden ergänzen.`, 'customer_incomplete'); }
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
      if (body.customerId) await assertCustomerAccess(db, req.user!, body.customerId);
      if (customer) { const m = missingCustomer(customer, (await getInvoiceSettings(db)).workflow.eInvoice); if (m.length) throw new HttpError(400, `Rechnung an „${customer.name}“ nicht möglich: Beim Kunden fehlen Angaben für die E-Rechnung: ${m.join(', ')}. Bitte zuerst beim Kunden ergänzen.`, 'customer_incomplete'); }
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
          items: items.map((i) => ({ title: i.title, description: i.description, quantity: i.quantity, unit: i.unit, unitPriceCents: i.unitPriceCents, discountPct: i.discountPct, taxRate: i.taxRate, netCents: i.netCents, stbvv: i.stbvv as PdfInvoice['items'][number]['stbvv'], period: i.period as PdfInvoice['items'][number]['period'] })),
          totals: { subtotalCents: fresh!.netCents + fresh!.discountAmountCents, discountAmountCents: fresh!.discountAmountCents, discountPct: fresh!.discountPct, netCents: fresh!.netCents, taxCents: fresh!.taxCents, grossCents: fresh!.grossCents, breakdown: fresh!.taxBreakdown as PdfInvoice['totals']['breakdown'] },
        };
        const input = { settings: seller, invoice: doc, customerExtra: { email: customerNow.email, leitwegId: customerNow.leitwegId, vatId: customerNow.vatId } };
        // E-Rechnung nur, wenn eingeschaltet und der Kunde eine E-Mail-Adresse hat – sonst Papierrechnung (normales PDF)
        const wantX = settings.workflow.eInvoice && hasMail(customerNow);
        const probs = wantX ? einvoiceProblems(input, 'zugferd') : [];
        if (probs.length) throw new HttpError(400, `Für die E-Rechnung fehlen Angaben: ${probs.join(', ')}.`, 'validation');
        const xmlZugferd = wantX ? buildEInvoiceXml(input, 'zugferd') : null;
        const xmlXrechnung = !wantX || einvoiceProblems(input, 'xrechnung').length ? null : buildEInvoiceXml(input, 'xrechnung');
        await tx.update(invoices).set({ number, status: 'open', customer: customerNow, seller, dueDate: doc.dueDate, xmlZugferd, xmlXrechnung, approvedAt: new Date(), approvedBy: req.user!.id, updatedAt: new Date() }).where(eq(invoices.id, id));
        await archivePdf(tx, id, settings);
        await logEvent(tx, id, req.user ?? undefined, 'approved', `Rechnungsnummer ${number}`);
      });
      const { inv, items } = await loadInvoice(id);
      await autoPrint(req, inv);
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
        const { doc } = await docFor(st!, items.map((r) => ({ ...r, quantity: -r.quantity, netCents: -r.netCents })), { settings, storno: { number: cur.number!, date: cur.issueDate, sha: cur.pdfSha256 } });
        const cust = cur.customer as { email?: string; leitwegId?: string; vatId?: string };
        const input = { settings: { company: settings.company, bank: settings.bank }, invoice: { ...doc, number } as PdfInvoice & { number: string }, customerExtra: { email: cust.email, leitwegId: cust.leitwegId, vatId: cust.vatId } };
        const wantX = settings.workflow.eInvoice && hasMail(cust);
        const xmlZugferd = !wantX || einvoiceProblems(input, 'zugferd').length ? null : buildEInvoiceXml(input, 'zugferd');
        const xmlXrechnung = !wantX || einvoiceProblems(input, 'xrechnung').length ? null : buildEInvoiceXml(input, 'xrechnung');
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
      if (!hasMail(cu)) return { delivery: 'print' as const, to: settings.workflow.printMail, printMailMissing: !settings.workflow.printMail.trim(), ...printDraft(inv), hasXrechnung: false, attachXmlDefault: false, mailReady: await mailReady(db), sentAt: inv.sentAt, sentTo: inv.sentTo };
      return { delivery: 'email' as const, to: cu.email ?? '', printMailMissing: false, subject: fillMail(settings.workflow.mailSubject, inv, seller), body: fillMail(settings.workflow.mailBody, inv, seller), hasXrechnung: !!inv.xmlXrechnung, attachXmlDefault: !!cu.leitwegId, mailReady: await mailReady(db), sentAt: inv.sentAt, sentTo: inv.sentTo };
    });
    app.post('/invoicing/invoices/:id/send', async (req) => {
      needSender(req);
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z.object({ to: z.string().trim().default(''), cc: z.array(z.string().trim().email()).max(5).default([]), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000), attachXml: z.boolean().default(false) }).parse(req.body ?? {});
      const { inv } = await loadInvoice(id);
      if (inv.status !== 'open' && inv.status !== 'paid' && inv.kind !== 'storno') throw new HttpError(409, 'Nur freigegebene Rechnungen lassen sich versenden.', 'conflict');
      // Kunde ohne E-Mail: Papierrechnung – die Mail geht an das Druck-Postfach aus den Einstellungen
      const print = !hasMail(inv.customer as { email?: string });
      if (print) {
        body.to = (await getInvoiceSettings(db)).workflow.printMail.trim();
        if (!body.to) throw new HttpError(400, 'Dieser Kunde hat keine E-Mail-Adresse. Bitte unter Einstellungen → Rechnungen die „E-Mail-Adresse zum Ausdrucken“ eintragen.', 'validation');
        body.attachXml = false; body.cc = [];
      } else if (!z.string().email().safeParse(body.to).success) throw new HttpError(400, 'Bitte eine gültige E-Mail-Adresse angeben.', 'validation');
      if (!(await mailReady(db))) throw new HttpError(400, 'Der E-Mail-Versand ist nicht eingerichtet (Office 365 unter Einstellungen). Du kannst die Rechnung als PDF laden und „Als versendet markieren“.', 'validation');
      const pdf = await storedPdf(inv);
      const nm = (inv.number ?? 'Rechnung').replace(/[^\w.-]+/g, '_');
      const attachments = [{ name: `${inv.kind === 'storno' ? 'Storno' : 'Rechnung'}_${nm}.pdf`, contentType: 'application/pdf', contentBase64: pdf.toString('base64') }];
      if (body.attachXml && inv.xmlXrechnung) attachments.push({ name: `XRechnung_${nm}.xml`, contentType: 'application/xml', contentBase64: Buffer.from(inv.xmlXrechnung, 'utf8').toString('base64') });
      const company = (inv.seller as { company: InvoiceSettings['company'] } | null)?.company;
      try {
        await sendMailNow(db, customerInvoiceMail(body.to, body.subject, body.body, { cc: body.cc, bcc: (await getInvoiceSettings(db)).workflow.bccMail, replyTo: company?.email || undefined, attachments }));
      } catch (e) {
        const err = e as GraphError;
        throw new HttpError(502, `Die E-Mail konnte nicht gesendet werden: ${err.message}${err instanceof GraphError ? mailHint(err) : ''}`, 'upstream');
      }
      await db.update(invoices).set({ sentAt: new Date(), sentTo: body.to, updatedAt: new Date() }).where(eq(invoices.id, id));
      await logEvent(db, id, req.user ?? undefined, 'sent', `${print ? 'Zum Ausdrucken an ' : 'An '}${body.to}${body.cc.length ? ` (Kopie: ${body.cc.join(', ')})` : ''}`);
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
