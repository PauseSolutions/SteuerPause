import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { buildPayload, open, runImport, seal, SECTIONS, SENSITIVE } from '../lib/backup.js';
import { revokeSessions, requireRole, tokenFromRequest } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';
import { invalidateSettings } from '../lib/settings.js';
import { recalcAbsenceDays } from '../lib/services.js';

const sectionsS = z.array(z.enum(SECTIONS)).min(1, 'Bitte mindestens einen Bereich wählen');

/**
 * Export/Import für den Umzug zwischen Installationen (z. B. beta.steuer-pause.de → lokaler Server).
 * Nur Teamleitung, nur mit Anmeldung (kein API-Schlüssel). Bereiche mit Geheimnissen (Zugänge, Office 365) werden
 * nur verschlüsselt mit einem Passwort ausgegeben.
 */
export function backupRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole('chef'));
    app.addHook('preHandler', async (req) => {
      if (req.user?.viaApiKey) throw new HttpError(403, 'Export und Import sind nur mit einer Anmeldung möglich, nicht mit einem API-Schlüssel.', 'forbidden');
    });

    app.post('/backup/export', async (req, reply) => {
      const b = z.object({ sections: sectionsS, passphrase: z.string().max(200).optional() }).parse(req.body);
      const sections = SECTIONS.filter((s) => b.sections.includes(s));
      const payload = await buildPayload(db, sections);
      const env = await seal(payload, sections, b.passphrase, 'Steuer-Pause');
      const day = new Date().toISOString().slice(0, 10);
      reply.header('content-disposition', `attachment; filename="steuerpause-export-${day}.json"`).header('cache-control', 'no-store');
      return env;
    });

    /** Inhalt einer Datei ansehen (ohne etwas zu ändern): welche Bereiche, wie viele Datensätze */
    app.post('/backup/inspect', { bodyLimit: 100 * 1024 * 1024 }, async (req) => {
      const b = z.object({ file: z.unknown(), passphrase: z.string().max(200).optional() }).parse(req.body);
      const o = await open(b.file, b.passphrase);
      const p = o.payload;
      return {
        createdAt: o.createdAt, source: o.source ?? null, sections: o.sections, sensitive: o.sections.some((s) => SENSITIVE.includes(s)),
        counts: {
          persons: p.persons?.users.length ?? null,
          credentials: p.credentials ? p.credentials.users.length + p.credentials.apiKeys.length : null,
          masterdata: p.masterdata ? p.masterdata.clients.length + p.masterdata.invoiceCustomers.length + p.masterdata.invoiceServices.length + p.masterdata.invoiceTemplates.length + p.masterdata.companyHolidays.length : null,
          m365: p.m365 ? 1 : p.m365 === null ? 0 : null,
        },
      };
    });

    app.post('/backup/import', { bodyLimit: 100 * 1024 * 1024 }, async (req) => {
      const b = z.object({
        file: z.unknown(), passphrase: z.string().max(200).optional(), sections: sectionsS,
        mode: z.enum(['merge', 'overwrite']).default('merge'), dryRun: z.boolean().default(true),
      }).parse(req.body);
      const o = await open(b.file, b.passphrase);
      const missing = b.sections.filter((s) => !o.sections.includes(s));
      if (missing.length) throw new HttpError(400, 'Die Datei enthält diese Bereiche nicht: ' + missing.join(', '), 'invalid_file');
      const report = await runImport(db, { payload: o.payload, sections: SECTIONS.filter((s) => b.sections.includes(s)), mode: b.mode, actorId: req.user!.id, dryRun: b.dryRun });
      if (!b.dryRun) {
        invalidateSettings(db);
        if (report.after.recalcAbsences) await recalcAbsenceDays(db);
        for (const id of report.after.revoke) await revokeSessions(db, id, id === req.user!.id ? tokenFromRequest(req) : undefined);
      }
      return { dryRun: b.dryRun, mode: b.mode, sections: report.sections, notes: report.notes };
    });
  };
}
