import { asc, eq } from 'drizzle-orm';

import type { FastifyInstance, RouteShorthandOptions } from 'fastify';

import { z } from 'zod';

import type { Db } from '../db/index.js';

import { invoiceServices } from '../db/schema.js';

import { HttpError } from '../lib/http.js';

import { ratesFromXml, type LawRate } from '../lib/stbvvRates.js';
import { loadLawXml } from '../lib/stbvvUpdate.js';
import { STANDARD_SERVICES } from '../data/standard-services.js';

import { compare, expectKey, fetchLaw, getActive, resetActive, saveActive } from '../lib/stbvvUpdate.js';

import { feeCents, fullFeeCents, STBVV_TABLE_NAMES, type StbvvTable } from '../lib/stbvv.js';

const uuid = z.string().uuid();
const tableEnum = z.enum(['A', 'B', 'C']);
const txt = (max = 300) => z.string().max(max).default('');

const serviceBody = z.object({
  name: z.string().trim().min(1, 'Bitte eine Bezeichnung angeben').max(200), description: txt(2000), area: txt(100), kind: z.enum(['fixed', 'hourly', 'stbvv']).default('fixed'), billing: z.enum(['once', 'monthly', 'yearly']).default('once'),
  unit: txt(30).default('Stk.'), unitPriceCents: z.number().int().min(0).max(1_000_000_000).default(0), taxRate: z.number().min(0).max(100).default(19),
  stbvvTable: tableEnum.nullish(), tenthFrom: z.number().min(0).max(100).nullish(), tenthTo: z.number().min(0).max(100).nullish(), tenthDefault: z.number().min(0).max(100).nullish(),
  rateBase: z.union([z.literal(10), z.literal(20)]).default(10), valueLabel: txt(200), valueMin: z.number().min(0).nullish(), paragraph: txt(100), active: z.boolean().default(true), favorite: z.boolean().default(false),
});

export function registerCatalog(app: FastifyInstance, db: Db, chefOnly: RouteShorthandOptions) {
    /* ------------------------------------------------ Leistungen, Standardkatalog, Gebührenrechner */
    app.get('/invoicing/services', async () => db.select().from(invoiceServices).orderBy(asc(invoiceServices.area), asc(invoiceServices.name)));
    app.post('/invoicing/services', chefOnly, async (req, reply) => {
      const [s] = await db.insert(invoiceServices).values({ ...serviceBody.parse(req.body), source: 'custom' }).returning();
      return reply.code(201).send(s);
    });
    app.patch('/invoicing/services/:id', chefOnly, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      // nur die mitgeschickten Felder ändern (partial() würde sonst Vorgabewerte wie „aktiv“ oder „Abrechnung“ zurücksetzen)
      const sent = Object.keys((req.body ?? {}) as object);
      const parsed = serviceBody.partial().parse(req.body) as Record<string, unknown>;
      const patch = Object.fromEntries(Object.entries(parsed).filter(([k]) => sent.includes(k)));
      const [s] = await db.update(invoiceServices).set(patch).where(eq(invoiceServices.id, id)).returning();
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
      /* Gebührenrahmen kommen beim Import aus dem offiziellen XML (gesetze-im-internet.de): Bruch, Nenner (/10 oder /20) und Grenzen.
         Nur wenn das XML nicht erreichbar ist oder eine Stelle nicht eindeutig zu finden ist, gelten die eingebauten Werte. */
      let law = new Map<string, LawRate>(); let xmlOk = false;
      if (pick.some((s) => s.kind === 'stbvv')) {
        try { law = ratesFromXml(await loadLawXml(), pick.filter((s) => s.kind === 'stbvv').map((s) => s.paragraph)); xmlOk = true; } catch { /* eingebaute Werte */ }
      }
      const rateOf = (s: (typeof pick)[number]) => {
        const r = law.get(s.paragraph);
        if (!r) return { tenthFrom: s.tenthFrom ?? null, tenthTo: s.tenthTo ?? null, tenthDefault: s.tenthDefault ?? null, rateBase: s.rateBase ?? 10 };
        const d = s.tenthDefault;
        return { tenthFrom: r.from, tenthTo: r.to, tenthDefault: d != null && d >= r.from && d <= r.to ? d : (r.from + r.to) / 2, rateBase: r.base };
      };
      if (pick.length) await db.insert(invoiceServices).values(pick.map((s) => ({ name: s.name, description: s.description, area: s.area, kind: s.kind, unit: s.unit, unitPriceCents: s.unitPriceCents ?? 0, taxRate: 19, stbvvTable: s.stbvvTable ?? null, ...rateOf(s), valueLabel: s.valueLabel ?? '', valueMin: s.valueMin ?? null, paragraph: s.paragraph, source: 'standard', standardKey: s.key })));
      const stb = pick.filter((s) => s.kind === 'stbvv');
      return { imported: pick.length, fromXml: stb.filter((s) => law.has(s.paragraph)).length, stbvv: stb.length, xmlReachable: xmlOk };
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


}
