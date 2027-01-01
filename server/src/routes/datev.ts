import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { datevIntegration, datevStaff, users } from '../db/schema.js';
import { requireRole } from '../lib/auth.js';
import { encryptSecret } from '../lib/crypto.js';
import { applyOwners, fetchFromDatev, probeRights, ingest, loadConfig, loadRow, normalizeClient, normalizeEmployee, overview, recordResult, syncFromDatev } from '../lib/datev.js';
import { HttpError, uuid } from '../lib/http.js';

const str = z.string().trim();

/** DATEV-Anbindung (nur Teamleitung): Verbindung, Abruf der Mandanten mit Zuständigen, Abgleich der Mitarbeiter. Das Passwort wird verschlüsselt gespeichert und nie ausgeliefert. */
export function datevRoutes(db: Db) {
  const view = async () => {
    const r = await loadRow(db);
    return {
      enabled: r?.enabled ?? false, baseUrl: r?.baseUrl ?? '', username: r?.username ?? '', hasPassword: !!r?.passwordEnc, verifyTls: r?.verifyTls ?? true,
      clientsPath: r?.clientsPath ?? '/master-data/v1/clients', employeesPath: r?.employeesPath ?? '/master-data/v1/employees', responsibleField: r?.responsibleField ?? '', responsibilitiesPath: r?.responsibilitiesPath ?? '/master-data/v1/clients/{id}/responsibilities',
      lastSyncAt: r?.lastSyncAt ?? null, lastError: r?.lastError ?? null, lastSummary: r?.lastSummary ?? null,
    };
  };

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole('chef'));

    app.get('/integrations/datev', async () => view());

    app.put('/integrations/datev', async (req) => {
      const b = z.object({
        enabled: z.boolean(), baseUrl: str.max(300), username: str.max(200), password: z.string().max(500).optional(), verifyTls: z.boolean(),
        clientsPath: str.max(200).default('/master-data/v1/clients'), employeesPath: str.max(200).default('/master-data/v1/employees'), responsibleField: str.max(100), responsibilitiesPath: str.max(200).default('/master-data/v1/clients/{id}/responsibilities'),
      }).parse(req.body);
      const cur = await loadRow(db);
      if (b.baseUrl && !/^https?:\/\/[^\s/]+/i.test(b.baseUrl)) throw new HttpError(400, 'Die Adresse muss mit http:// oder https:// beginnen, z. B. http://datev-server:58454/datev/api', 'datev_incomplete');
      if (b.enabled && !b.baseUrl) throw new HttpError(400, 'Zum Aktivieren fehlt die Adresse des DATEV-Servers.', 'datev_incomplete');
      const pw = b.password?.trim() ? encryptSecret(b.password.trim()) : b.username ? cur?.passwordEnc ?? null : null; // ohne Benutzer kein Passwort
      const values = {
        enabled: b.enabled, baseUrl: b.baseUrl || null, username: b.username || null, passwordEnc: pw, verifyTls: b.verifyTls,
        clientsPath: b.clientsPath || '/master-data/v1/clients', employeesPath: b.employeesPath || '/master-data/v1/employees', responsibleField: b.responsibleField || null, responsibilitiesPath: b.responsibilitiesPath,
      };
      await db.insert(datevIntegration).values({ id: 1, ...values }).onConflictDoUpdate({ target: datevIntegration.id, set: values });
      return view();
    });

    /** Verbindungstest: liest Mandanten und Mitarbeiter und zeigt den ersten Datensatz unverändert, damit man die Feldnamen sieht */
    app.post('/integrations/datev/test', async () => {
      const cfg = await loadConfig(db).catch(() => null);
      if (!cfg) return { ok: false, message: 'Bitte zuerst Adresse eintragen, die Anbindung aktivieren und speichern.' };
      try {
        const r = await fetchFromDatev(cfg, { responsibilitiesLimit: 40 }); // Stichprobe: die ersten 40 Mandanten
        const rs = r.responsibilities;
        const hints: string[] = [];
        if (r.rawClients && !r.clients.length) hints.push('Die Mandanten haben keine erkennbare Nummer/Name – Feldnamen siehe Rohdaten.');
        if (rs.error) hints.push(`Zuständigkeiten sind nicht abrufbar (${rs.error}). Ohne sie kennt die App keine Zugriffsrechte aus DATEV; der Pfad steht unter „Erweitert“.`);
        else if (rs.fetched && !rs.withData) hints.push(`Bei den ersten ${rs.fetched} Mandanten ist in DATEV niemand als zuständig eingetragen. Solange das so ist, gibt es keine „eigenen“ Mandanten, die oben stehen – sehen können alle verknüpften Mitarbeiter trotzdem alle.`);
        if (r.employeesError) hints.push(`Mitarbeiterliste nicht abrufbar (${r.employeesError}).`);
        const message = `Verbindung steht: ${r.clients.length} Mandanten, ${r.employees.length} Mitarbeiter. Zuständigkeiten: ${rs.withData} von ${rs.fetched} geprüften Mandanten haben Zuständige.`;
        return { ok: true, message, clients: r.clients.length, employees: r.employees.length, responsibilities: rs, hints, sample: r.sample, responsibilitySample: r.clients.filter((c) => c.access?.length).slice(0, 3).map((c) => ({ number: c.number, name: c.name, zustaendig: c.access!.map((p) => p.name) })) };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    });

    /** Rechte-Suche: probiert mögliche Pfade für Mandantenberechtigungen und zeigt die Antworten */
    app.post('/integrations/datev/probe-rights', async () => {
      const cfg = await loadConfig(db).catch(() => null);
      if (!cfg) throw new HttpError(400, 'Bitte zuerst die DATEV-Anbindung einrichten und speichern.');
      return { results: await probeRights(cfg) };
    });

    /** Mandanten und Zuständige aus DATEV holen und abgleichen */
    app.post('/integrations/datev/sync', async () => {
      const sum = await syncFromDatev(db);
      if (!sum) throw new HttpError(400, 'Die DATEV-Anbindung ist nicht aktiviert oder unvollständig.', 'datev_incomplete');
      return { summary: sum, status: await view() };
    });

    /**
     * Abgleich per Skript vom DATEV-Server aus (Windows-Anmeldung): nimmt die Antworten von DATEVconnect unverändert entgegen.
     * Mit `complete: true` werden Mandanten, die im Datenbestand fehlen, archiviert.
     */
    app.post('/integrations/datev/push', { bodyLimit: 50 * 1024 * 1024 }, async (req) => {
      const b = z.object({ clients: z.array(z.record(z.string(), z.unknown())), employees: z.array(z.record(z.string(), z.unknown())).default([]), complete: z.boolean().default(false), responsibleField: str.max(100).optional() }).parse(req.body);
      const row = await loadRow(db);
      const field = b.responsibleField || row?.responsibleField || null;
      const recs = b.clients.map((o) => normalizeClient(o, field)).filter((c): c is NonNullable<typeof c> => !!c);
      if (b.clients.length && !recs.length) throw new HttpError(400, 'Die Mandanten haben keine erkennbare Nummer (number) und keinen Namen (name).', 'invalid_file');
      const emps = b.employees.map(normalizeEmployee).filter((e): e is NonNullable<typeof e> => !!e);
      const sum = await ingest(db, { clients: recs, employees: emps, archiveMissing: b.complete });
      await recordResult(db, null, sum);
      return { summary: sum, received: { clients: b.clients.length, recognized: recs.length, employees: emps.length } };
    });

    app.get('/integrations/datev/overview', async () => overview(db));

    app.put('/integrations/datev/staff/:id', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { userId } = z.object({ userId: uuid.nullable() }).parse(req.body);
      if (userId && !(await db.select({ id: users.id }).from(users).where(eq(users.id, userId))).length) throw new HttpError(404, 'Benutzer nicht gefunden');
      const [s] = await db.update(datevStaff).set(userId ? { userId, manual: true } : { userId: null, manual: false }).where(eq(datevStaff.id, id)).returning();
      if (!s) throw new HttpError(404, 'DATEV-Mitarbeiter nicht gefunden');
      await applyOwners(db);
      return overview(db);
    });
  };
}
