import { count } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { calendarEvents, m365Integration } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { encryptSecret } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';
import { loadConfig, loadIntegration, syncAll, testConnection } from '../lib/m365.js';

/** Office-365-Anbindung (nur Chef). Das Client-Secret wird verschlüsselt gespeichert und nie ausgeliefert. */
export function integrationRoutes(db: Db) {
  const view = async () => {
    const row = await loadIntegration(db);
    const [{ n }] = (await db.select({ n: count() }).from(calendarEvents)) as [{ n: number }];
    return {
      enabled: row?.enabled ?? false,
      tenantId: row?.tenantId ?? '',
      clientId: row?.clientId ?? '',
      hasSecret: !!row?.clientSecretEnc,
      mailbox: row?.mailbox ?? '',
      lastSyncAt: row?.lastSyncAt ?? null,
      lastError: row?.lastError ?? null,
      eventCount: n,
    };
  };

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole('chef'));

    app.get('/integrations/m365', async () => view());

    app.put('/integrations/m365', async (req) => {
      const body = z
        .object({
          enabled: z.boolean(),
          tenantId: z.string().trim().max(200),
          clientId: z.string().trim().max(200),
          /** leer/fehlend = vorhandenes Secret behalten */
          clientSecret: z.string().max(500).optional(),
          mailbox: z.string().trim().max(320),
        })
        .parse(req.body);
      const existing = await loadIntegration(db);
      const secretEnc = body.clientSecret?.trim() ? encryptSecret(body.clientSecret.trim()) : (existing?.clientSecretEnc ?? null);
      if (body.enabled) {
        const missing = [!body.tenantId && 'Verzeichnis-ID (Tenant)', !body.clientId && 'Anwendungs-ID (Client)', !secretEnc && 'Client-Secret', !body.mailbox && 'Postfach'].filter(Boolean);
        if (missing.length) throw new HttpError(400, `Zum Aktivieren fehlt: ${missing.join(', ')}`, 'm365_incomplete');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.mailbox)) throw new HttpError(400, 'Das Postfach muss eine E-Mail-Adresse sein.');
      }
      const values = { enabled: body.enabled, tenantId: body.tenantId || null, clientId: body.clientId || null, mailbox: body.mailbox || null, clientSecretEnc: secretEnc };
      await db.insert(m365Integration).values({ id: 1, ...values }).onConflictDoUpdate({ target: m365Integration.id, set: values });
      return view();
    });

    app.post('/integrations/m365/test', async () => {
      const cfg = await loadConfig(db).catch(() => null);
      const row = await loadIntegration(db);
      if (!cfg) {
        const miss = !row?.tenantId || !row?.clientId || !row?.clientSecretEnc || !row?.mailbox;
        return { ok: false, message: miss ? 'Bitte zuerst alle Felder ausfüllen, die Anbindung aktivieren und speichern.' : 'Die Anbindung ist nicht aktiviert (Schalter oben und speichern).' };
      }
      return testConnection(cfg);
    });

    app.post('/integrations/m365/sync', async () => {
      const result = await syncAll(db);
      if (!result) throw new HttpError(400, 'Die Anbindung ist nicht aktiviert oder unvollständig.', 'm365_incomplete');
      return { ...result, status: await view() };
    });
  };
}
