import { asc, eq } from 'drizzle-orm';

import type { FastifyInstance, FastifyRequest } from 'fastify';

import { z } from 'zod';

import type { Db } from '../db/index.js';

import { invoiceEvents, invoiceReminderPdfs, invoiceReminders, invoices } from '../db/schema.js';

import { HttpError } from '../lib/http.js';

import { renderInvoicePdf, type PdfInvoice, dateDE } from '../lib/invoicePdf.js';

import { getInvoiceSettings, hasMail, type InvoiceSettings } from '../lib/invoiceSettings.js';

import { customerInvoiceMail, mailHint, mailReady, sendMailNow } from '../lib/mail.js';

import { GraphError } from '../lib/m365.js';

import { sha256 } from '../lib/pdfSign.js';

import { localDate } from '../lib/dates.js';

import { config } from '../config.js';

const uuid = z.string().uuid();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Datum als JJJJ-MM-TT');
export const MAX_REMINDERS = 2;
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const eur = (c: number) => `${(c / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })} €`;

export const reminderName = (level: number) => `${level}. Mahnung`;

/** Mahnungen (1. und 2.) zu offenen Rechnungen: anlegen, als PDF laden, per E-Mail versenden */
export function registerReminders(app: FastifyInstance, db: Db) {
  const needSender = (req: FastifyRequest) => { if (!req.user?.permissions.includes('invoices_send')) throw new HttpError(403, 'Mahnen darf nur, wer das Recht „Rechnungen: versenden“ hat.', 'forbidden'); };
  const loadInv = async (id: string) => {
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, id));
    if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
    return inv;
  };
  const list = (invoiceId: string) => db.select().from(invoiceReminders).where(eq(invoiceReminders.invoiceId, invoiceId)).orderBy(asc(invoiceReminders.level));
  const row = (r: typeof invoiceReminders.$inferSelect) => ({ id: r.id, level: r.level, issueDate: r.issueDate, dueDate: r.dueDate, feeCents: r.feeCents, interestCents: r.interestCents, note: r.note, createdByName: r.createdByName, sentAt: r.sentAt, sentTo: r.sentTo, createdAt: r.createdAt });

  const pdfFor = async (inv: typeof invoices.$inferSelect, r: typeof invoiceReminders.$inferSelect) => {
    const settings = await getInvoiceSettings(db);
    const seller = inv.seller as { company: InvoiceSettings['company']; bank: InvoiceSettings['bank'] } | null;
    const s = { ...settings, ...(seller ? { company: seller.company, bank: seller.bank } : {}) };
    const items: PdfInvoice['items'] = [{ title: `Offene Forderung aus Rechnung ${inv.number}`, description: `Rechnungsdatum ${dateDE(inv.issueDate)}, fällig am ${dateDE(inv.dueDate)}`, quantity: 1, unit: 'Stk.', unitPriceCents: inv.grossCents, discountPct: 0, taxRate: 0, netCents: inv.grossCents }];
    if (r.feeCents) items.push({ title: 'Mahngebühr', description: '', quantity: 1, unit: 'Stk.', unitPriceCents: r.feeCents, discountPct: 0, taxRate: 0, netCents: r.feeCents });
    if (r.interestCents) items.push({ title: 'Verzugszinsen', description: '', quantity: 1, unit: 'Stk.', unitPriceCents: r.interestCents, discountPct: 0, taxRate: 0, netCents: r.interestCents });
    const total = inv.grossCents + r.feeCents + r.interestCents;
    const prev = r.level > 1 ? ` Auf unsere vorherige Mahnung haben wir keine Zahlung erhalten.` : '';
    const doc: PdfInvoice = {
      number: null, status: 'open', title: reminderName(r.level), reference: inv.reference, issueDate: r.issueDate, serviceFrom: null, serviceTo: null, dueDate: r.dueDate, smallBusiness: true,
      reminder: { number: inv.number ?? '', date: inv.issueDate, sha: inv.pdfSha256 }, customer: inv.customer as PdfInvoice['customer'], items,
      intro: `Sehr geehrte Damen und Herren,\n\nleider konnten wir zu unserer Rechnung ${inv.number} vom ${dateDE(inv.issueDate)} über ${eur(inv.grossCents)} (fällig am ${dateDE(inv.dueDate)}) keinen Zahlungseingang feststellen.${prev}${r.note ? `\n\n${r.note}` : ''}`,
      outro: `Wir bitten Sie, den Gesamtbetrag von ${eur(total)} bis zum ${dateDE(r.dueDate)} auf das unten genannte Konto zu überweisen. Sollten Sie bereits gezahlt haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.`,
      totals: { netCents: total, taxCents: 0, grossCents: total, breakdown: [] },
    };
    return renderInvoicePdf(s, doc);
  };

  /** Festgeschriebenes PDF der Mahnung: wird nie neu erzeugt */
  const storedPdf = async (_inv: typeof invoices.$inferSelect, r: typeof invoiceReminders.$inferSelect) => {
    const [p] = await db.select().from(invoiceReminderPdfs).where(eq(invoiceReminderPdfs.reminderId, r.id));
    if (!p) throw new HttpError(409, 'Zu dieser Mahnung gibt es kein festgeschriebenes PDF im Archiv. Festgeschriebene PDFs werden aus Prinzip nicht neu erzeugt.', 'conflict');
    return p.data;
  };

  app.get('/invoicing/invoices/:id/reminders', async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const inv = await loadInv(id);
    const rs = await list(id);
    const today = localDate(new Date(), config.timezone);
    const level = rs.length + 1;
    return {
      reminders: rs.map(row),
      overdueDays: inv.dueDate ? Math.max(0, daysBetween(inv.dueDate, today)) : 0,
      next: inv.kind === 'invoice' && inv.status === 'open' && level <= MAX_REMINDERS ? { level, name: reminderName(level), issueDate: today, dueDate: addDays(today, 7), grossCents: inv.grossCents } : null,
    };
  });

  app.post('/invoicing/invoices/:id/reminders', async (req, reply) => {
    needSender(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({
      issueDate: dateStr.optional(), dueDate: dateStr.optional(),
      feeCents: z.number().int().min(0).max(100_000).default(0), interestCents: z.number().int().min(0).max(100_000_000).default(0), note: z.string().trim().max(1000).default(''),
    }).parse(req.body ?? {});
    const today = localDate(new Date(), config.timezone);
    const issueDate = body.issueDate ?? today;
    const dueDate = body.dueDate ?? addDays(issueDate, 7);
    if (dueDate <= issueDate) throw new HttpError(422, 'Die neue Zahlungsfrist muss nach dem Mahnungsdatum liegen.', 'unprocessable');
    // PDF vorab erzeugen (PGlite hat nur eine Verbindung: kein Lesen innerhalb der Transaktion)
    const pre = await loadInv(id);
    const preCount = (await list(id)).length;
    const draftRow = { id: '', invoiceId: id, level: preCount + 1, issueDate, dueDate, feeCents: body.feeCents, interestCents: body.interestCents, note: body.note, createdBy: null, createdByName: '', sentAt: null, sentTo: '', createdAt: new Date() } as typeof invoiceReminders.$inferSelect;
    const pdf = preCount < MAX_REMINDERS && pre.kind === 'invoice' && pre.status === 'open' ? await pdfFor(pre, draftRow) : null;
    await db.transaction(async (tx) => {
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, id)).for('update');
      if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
      if (inv.kind !== 'invoice' || inv.status !== 'open') throw new HttpError(409, 'Gemahnt werden können nur offene (noch nicht bezahlte, nicht stornierte) Rechnungen.', 'conflict');
      const have = await tx.select().from(invoiceReminders).where(eq(invoiceReminders.invoiceId, id));
      if (have.length >= MAX_REMINDERS) throw new HttpError(409, 'Es gibt schon eine 1. und eine 2. Mahnung zu dieser Rechnung.', 'conflict');
      const level = have.length + 1;
      if (!pdf || level !== draftRow.level) throw new HttpError(409, 'Die Mahnung wurde gerade von jemand anderem erstellt. Bitte neu laden.', 'conflict');
      const [row] = await tx.insert(invoiceReminders).values({ invoiceId: id, level, issueDate, dueDate, feeCents: body.feeCents, interestCents: body.interestCents, note: body.note, createdBy: req.user!.id, createdByName: req.user!.name }).returning();
      await tx.insert(invoiceReminderPdfs).values({ reminderId: row!.id, data: pdf, sha256: sha256(pdf) });
      await tx.insert(invoiceEvents).values({ invoiceId: id, userId: req.user!.id, userName: req.user!.name, kind: 'reminder', note: `${reminderName(level)} erstellt und festgeschrieben (neue Frist ${dateDE(dueDate)})` });
    });
    const rs = await list(id);
    return reply.code(201).send(row(rs[rs.length - 1]!));
  });

  app.get('/invoicing/invoices/:id/reminders/:level/pdf', async (req, reply) => {
    const { id, level } = z.object({ id: uuid, level: z.coerce.number().int().min(1).max(MAX_REMINDERS) }).parse(req.params);
    const inv = await loadInv(id);
    const r = (await list(id)).find((x) => x.level === level);
    if (!r) throw new HttpError(404, 'Mahnung nicht gefunden');
    const nm = (inv.number ?? 'Rechnung').replace(/[^\w.-]+/g, '_');
    return reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="${level}-Mahnung_${nm}.pdf"`).send(await storedPdf(inv, r));
  });

  app.post('/invoicing/invoices/:id/reminders/:level/send', async (req) => {
    needSender(req);
    const { id, level } = z.object({ id: uuid, level: z.coerce.number().int().min(1).max(MAX_REMINDERS) }).parse(req.params);
    const body = z.object({ to: z.string().trim().email('Bitte eine gültige E-Mail-Adresse angeben.').optional(), subject: z.string().trim().max(200).optional(), body: z.string().trim().max(5000).optional() }).parse(req.body ?? {});
    const inv = await loadInv(id);
    const r = (await list(id)).find((x) => x.level === level);
    if (!r) throw new HttpError(404, 'Mahnung nicht gefunden');
    const cu = inv.customer as { email?: string; name?: string; contact?: string; street?: string; zip?: string; city?: string; country?: string };
    const settings0 = await getInvoiceSettings(db);
    // Kunde ohne E-Mail: Papier-Mahnung – die Mail geht an das Druck-Postfach aus den Einstellungen („Bitte ausdrucken und verschicken“)
    const print = !hasMail(cu);
    const to = print ? settings0.workflow.printMail.trim() : (body.to ?? cu.email ?? '');
    if (!to) throw new HttpError(400, print ? 'Dieser Kunde hat keine E-Mail-Adresse. Bitte unter Einstellungen → Rechnungen die „E-Mail-Adresse zum Ausdrucken“ eintragen oder das PDF laden.' : 'Bitte eine gültige E-Mail-Adresse angeben.', 'validation');
    if (!(await mailReady(db))) throw new HttpError(400, 'Der E-Mail-Versand ist nicht eingerichtet (Office 365 unter Einstellungen). Du kannst die Mahnung als PDF laden.', 'validation');
    const pdf = await storedPdf(inv, r);
    const company = (inv.seller as { company: InvoiceSettings['company'] } | null)?.company;
    const name = reminderName(level);
    const anschrift = [cu.name, cu.contact, cu.street, [cu.zip, cu.city].filter(Boolean).join(' '), cu.country && cu.country !== 'Deutschland' ? cu.country : ''].filter((x) => x && x.trim()).join('\n');
    const subject = print ? `Bitte ausdrucken und verschicken: ${name} zu Rechnung ${inv.number} – ${cu.name ?? ''}`.slice(0, 200) : body.subject || `${name} zu Rechnung ${inv.number}`;
    const text = print ? `Bitte ausdrucken und verschicken.\n\n${name} zu Rechnung ${inv.number}. Der Kunde hat keine E-Mail-Adresse, die Mahnung geht deshalb per Post.\n\nAnschrift:\n${anschrift}\n\nDas PDF hängt an.` : body.body || `Guten Tag,\n\nanbei erhalten Sie die ${name} zu unserer Rechnung ${inv.number}. Bitte überweisen Sie den offenen Betrag bis zum ${dateDE(r.dueDate)}.\n\nMit freundlichen Grüßen\n${company?.name ?? ''}`;
    try {
      await sendMailNow(db, customerInvoiceMail(to, subject, text, { cc: [], bcc: settings0.workflow.bccMail, replyTo: company?.email || undefined, attachments: [{ name: `${level}-Mahnung_${(inv.number ?? '').replace(/[^\w.-]+/g, '_')}.pdf`, contentType: 'application/pdf', contentBase64: pdf.toString('base64') }] }));
    } catch (e) {
      const err = e as GraphError;
      throw new HttpError(502, `Die E-Mail konnte nicht gesendet werden: ${err.message}${err instanceof GraphError ? mailHint(err) : ''}`, 'upstream');
    }
    await db.update(invoiceReminders).set({ sentAt: new Date(), sentTo: to }).where(eq(invoiceReminders.id, r.id));
    await db.insert(invoiceEvents).values({ invoiceId: id, userId: req.user!.id, userName: req.user!.name, kind: 'reminder_sent', note: `${name} an ${to}` });
    return row((await list(id)).find((x) => x.level === level)!);
  });
}
