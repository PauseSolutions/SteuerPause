import { count, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import {
  absences, boards, clients, invoiceCustomers, invoiceEvents, invoiceItems, invoicePdfs, invoiceReminderPdfs, invoiceReminders, invoices, timeEntries, users,
} from '../db/schema.js';
import { requireRole, verifyPassword } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';
import { getInvoiceSettings, saveInvoiceSettings } from '../lib/invoiceSettings.js';

/** Bereiche der „Danger Zone“. Benutzer, Stammdaten (Sollzeiten, Urlaubsansprüche), Rechte, Einstellungen und Zugänge bleiben immer unangetastet. */
export const RESET_SCOPES = ['time', 'absences', 'invoices', 'invoiceCustomers', 'clients', 'boards'] as const;
export type ResetScope = (typeof RESET_SCOPES)[number];
export const CONFIRM_PHRASE = 'ZURÜCKSETZEN';

export function dangerZoneRoutes(db: Db) {
  async function counts() {
    const n = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
    return {
      time: await n(db.select({ n: count() }).from(timeEntries)),
      absences: await n(db.select({ n: count() }).from(absences)),
      invoices: await n(db.select({ n: count() }).from(invoices)),
      invoiceCustomers: await n(db.select({ n: count() }).from(invoiceCustomers)),
      clients: await n(db.select({ n: count() }).from(clients).where(eq(clients.kind, 'client'))),
      boards: await n(db.select({ n: count() }).from(boards)),
    } satisfies Record<ResetScope, number>;
  }

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole('chef'));
    app.addHook('preHandler', async (req) => {
      if (req.user?.viaApiKey) throw new HttpError(403, 'Zurücksetzen ist nur mit einer Anmeldung möglich, nicht mit einem API-Schlüssel.', 'forbidden');
    });

    app.get('/admin/reset/counts', async () => counts());

    app.post('/admin/reset', async (req) => {
      const b = z.object({
        scopes: z.array(z.enum(RESET_SCOPES)).min(1, 'Bitte mindestens einen Bereich wählen').max(RESET_SCOPES.length),
        password: z.string().min(1, 'Bitte dein Passwort eingeben').max(500),
        confirm: z.string(),
      }).parse(req.body);
      if (b.confirm.trim() !== CONFIRM_PHRASE) throw new HttpError(400, `Zur Bestätigung bitte „${CONFIRM_PHRASE}“ eintippen.`, 'validation');
      const [me] = await db.select().from(users).where(eq(users.id, req.user!.id));
      if (!me || !(await verifyPassword(me.passwordHash, b.password))) throw new HttpError(400, 'Passwort falsch', 'wrong_password');

      const want = new Set<ResetScope>(b.scopes);
      if (want.has('clients')) want.add('time'); // Zeiten hängen an Mandanten und Leistungen
      const before = await counts();
      await db.transaction(async (tx) => {
        if (want.has('time')) await tx.delete(timeEntries);
        if (want.has('absences')) await tx.delete(absences); // Kalendereinträge hängen per Fremdschlüssel daran
        if (want.has('invoices')) {
          // Das Revisionsarchiv sperrt Änderungen per Datenbank-Trigger; für das bewusste Zurücksetzen wird er nur in dieser Transaktion abgeschaltet
          const locks: [string, string][] = [['invoice_pdfs', 'invoice_pdfs_immutable'], ['invoice_reminder_pdfs', 'invoice_reminder_pdfs_immutable'], ['invoice_reminders', 'invoice_reminders_no_delete']];
          for (const [t, trg] of locks) await tx.execute(sql.raw(`ALTER TABLE "${t}" DISABLE TRIGGER "${trg}"`));
          await tx.delete(invoiceReminderPdfs); await tx.delete(invoiceReminders); await tx.delete(invoiceEvents);
          await tx.delete(invoiceItems); await tx.delete(invoicePdfs); await tx.delete(invoices);
          for (const [t, trg] of locks) await tx.execute(sql.raw(`ALTER TABLE "${t}" ENABLE TRIGGER "${trg}"`));
        }
        if (want.has('invoiceCustomers')) await tx.delete(invoiceCustomers);
        if (want.has('clients')) await tx.delete(clients).where(eq(clients.kind, 'client')); // „Intern“ bleibt; Leistungen, Zugriffe und Sperren hängen per Fremdschlüssel daran
        if (want.has('boards')) await tx.delete(boards);
      });
      if (want.has('invoices')) { // Rechnungsnummern beginnen wieder bei 1
        const s = await getInvoiceSettings(db);
        await saveInvoiceSettings(db, { ...s, numbering: { ...s.numbering, counters: {} } });
      }
      req.log.warn({ user: req.user!.email, scopes: [...want] }, 'Danger Zone: Daten zurückgesetzt');
      const after = await counts();
      return { ok: true, deleted: Object.fromEntries(RESET_SCOPES.filter((s) => want.has(s)).map((s) => [s, before[s] - after[s]])) };
    });
  };
}
