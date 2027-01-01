import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import {
  apiKeys, clients, clientServices, companyHolidays, invoiceCustomers, invoiceServices, invoiceSettings, invoiceTemplates,
  m365Integration, settings, users, vacationEntitlements, workSchedules,
} from '../db/schema.js';
import { hashPassword } from './auth.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { HttpError } from './http.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/* ───────────────────────── Bereiche ───────────────────────── */

export const SECTIONS = ['persons', 'credentials', 'masterdata', 'm365'] as const;
export type Section = (typeof SECTIONS)[number];
/** Bereiche mit Geheimnissen: die Datei wird dann immer mit einem Passwort verschlüsselt */
export const SENSITIVE: Section[] = ['credentials', 'm365'];
export const FORMAT = 'steuerpause-export';
export const VERSION = 1;

const dayTemplate = z.object({ start: z.string(), end: z.string(), breakAt: z.string(), breakMin: z.number() });
const str = z.string();
const dateS = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const personsS = z.object({
  users: z.array(z.object({
    email: z.string().email().transform((s) => s.toLowerCase()),
    name: str.min(1),
    role: z.enum(['chef', 'ma']),
    state: str.nullable(),
    employmentStart: dateS,
    employmentEnd: dateS.nullable(),
    openingOvertimeHours: z.number(),
    timeBinding: z.boolean(),
    active: z.boolean(),
    archived: z.boolean(),
    permissions: z.array(str).nullable(),
    theme: str,
    dayTemplates: z.record(str, dayTemplate).nullable(),
    schedules: z.array(z.object({ validFrom: dateS, weeklyHours: z.number().nullable(), monthlyHours: z.number().nullable(), workdays: str, vacationWeekdays: str.nullable() })),
    entitlements: z.array(z.object({ year: z.number().int(), days: z.number(), carryover: z.number() })),
  })),
});
const credentialsS = z.object({
  users: z.array(z.object({ email: z.string().email().transform((s) => s.toLowerCase()), passwordHash: str.min(20), mustChangePassword: z.boolean() })),
  apiKeys: z.array(z.object({ name: str, keyHash: str, prefix: str, createdByEmail: z.string().email().transform((s) => s.toLowerCase()) })),
});
const masterS = z.object({
  settings: z.object({
    lockedUntil: dateS.nullable(), overtimeStart: dateS.nullable().optional(), pastDaysLimit: z.number().int().nullable(), futureDaysLimit: z.number().int().nullable().optional(), chefBypassLock: z.boolean(), companyName: str, companyState: str,
    defaultDay: dayTemplate, sickNoteAfterDays: z.number().int().nullable(), notifyNewRequest: z.boolean(), notifyDecision: z.boolean(), mailSender: str.nullable(),
  }).nullable(),
  companyHolidays: z.array(z.object({ date: dateS, name: str, half: z.boolean() })),
  clients: z.array(z.object({
    kind: z.enum(['internal', 'client']), number: str.nullable(), name: str, active: z.boolean(), source: str, ownerEmail: str.nullable(),
    street: str, zip: str, city: str, country: str, email: str, phone: str,
    services: z.array(z.object({ name: str, sort: z.number().int(), active: z.boolean() })),
  })),
  invoiceSettings: z.record(str, z.unknown()).nullable(),
  invoiceCustomers: z.array(z.object({
    number: str, name: str, contact: str, street: str, zip: str, city: str, country: str, email: str, phone: str, vatId: str, leitwegId: str, notes: str, archived: z.boolean(),
    clientKey: str.nullable(),
  })),
  invoiceServices: z.array(z.object({
    key: str, name: str, description: str, area: str, kind: str, unit: str, unitPriceCents: z.number().int(), taxRate: z.number(), stbvvTable: str.nullable(),
    tenthFrom: z.number().nullable(), tenthTo: z.number().nullable(), tenthDefault: z.number().nullable(), rateBase: z.number().int(), valueLabel: str, valueMin: z.number().nullable(),
    paragraph: str, source: str, standardKey: str.nullable(), active: z.boolean(),
  })),
  invoiceTemplates: z.array(z.object({
    name: str, description: str, title: str, intro: str, outro: str, discountPct: z.number(), discountCents: z.number().int(), position: z.number().int(),
    items: z.array(z.record(str, z.unknown())),
  })),
});
const m365S = z.object({ enabled: z.boolean(), tenantId: str.nullable(), clientId: str.nullable(), mailbox: str.nullable(), clientSecret: str.nullable() });

const payloadS = z.object({ persons: personsS.optional(), credentials: credentialsS.optional(), masterdata: masterS.optional(), m365: m365S.nullable().optional() });
export type Payload = z.infer<typeof payloadS>;

/* ───────────────────────── Datei-Hülle (verschlüsselt, wenn sensibel) ───────────────────────── */

interface Envelope {
  format: typeof FORMAT; version: number; createdAt: string; sections: Section[]; source?: string;
  encrypted: boolean;
  /** unverschlüsselt */
  payload?: Payload;
  /** verschlüsselt (AES-256-GCM, Schlüssel per scrypt aus dem Passwort) */
  crypto?: { kdf: 'scrypt'; salt: string; iv: string; tag: string; data: string };
}

export async function seal(payload: Payload, sections: Section[], passphrase: string | undefined, source: string): Promise<Envelope> {
  const base = { format: FORMAT, version: VERSION, createdAt: new Date().toISOString(), sections, source } as const;
  if (!sections.some((s) => SENSITIVE.includes(s))) return { ...base, encrypted: false, payload };
  if (!passphrase || passphrase.length < 10) throw new HttpError(400, 'Für Zugänge und die Office-365-Anbindung ist ein Passwort für die Datei nötig (mindestens 10 Zeichen).', 'passphrase_required');
  const salt = randomBytes(16); const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', await scrypt(passphrase, salt, 32), iv);
  const data = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
  return { ...base, encrypted: true, crypto: { kdf: 'scrypt', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') } };
}

export async function open(env: unknown, passphrase: string | undefined): Promise<{ payload: Payload; sections: Section[]; createdAt: string; source?: string }> {
  const e = z.object({
    format: z.literal(FORMAT), version: z.number(), createdAt: str, sections: z.array(z.enum(SECTIONS)), source: str.optional(), encrypted: z.boolean(),
    payload: z.unknown().optional(), crypto: z.object({ kdf: z.literal('scrypt'), salt: str, iv: str, tag: str, data: str }).optional(),
  }).safeParse(env);
  if (!e.success) throw new HttpError(400, 'Das ist keine Steuer-Pause-Exportdatei.', 'invalid_file');
  const f = e.data;
  if (f.version > VERSION) throw new HttpError(400, 'Die Datei stammt aus einer neueren Version der Anwendung. Bitte zuerst diese Installation aktualisieren.', 'invalid_file');
  let raw: unknown;
  if (f.encrypted) {
    if (!passphrase) throw new HttpError(400, 'Die Datei ist verschlüsselt. Bitte das Passwort eingeben, das beim Export vergeben wurde.', 'passphrase_required');
    if (!f.crypto) throw new HttpError(400, 'Die Datei ist beschädigt.', 'invalid_file');
    try {
      const d = createDecipheriv('aes-256-gcm', await scrypt(passphrase, Buffer.from(f.crypto.salt, 'base64'), 32), Buffer.from(f.crypto.iv, 'base64'));
      d.setAuthTag(Buffer.from(f.crypto.tag, 'base64'));
      raw = JSON.parse(Buffer.concat([d.update(Buffer.from(f.crypto.data, 'base64')), d.final()]).toString('utf8'));
    } catch {
      throw new HttpError(400, 'Das Passwort stimmt nicht (oder die Datei wurde verändert).', 'wrong_passphrase');
    }
  } else raw = f.payload;
  const p = payloadS.safeParse(raw);
  if (!p.success) throw new HttpError(400, `Die Datei hat ein ungültiges Format (${p.error.issues[0]?.path.join('.') ?? ''}: ${p.error.issues[0]?.message ?? ''}).`, 'invalid_file');
  return { payload: p.data, sections: f.sections, createdAt: f.createdAt, source: f.source };
}

/* ───────────────────────── Export ───────────────────────── */

export async function buildPayload(db: Db, sections: Section[]): Promise<Payload> {
  const out: Payload = {};
  const allUsers = await db.select().from(users).orderBy(users.email);
  const emailById = new Map(allUsers.map((u) => [u.id, u.email]));

  if (sections.includes('persons')) {
    const sch = await db.select().from(workSchedules);
    const ent = await db.select().from(vacationEntitlements);
    out.persons = {
      users: allUsers.map((u) => ({
        email: u.email, name: u.name, role: u.role, state: u.state, employmentStart: u.employmentStart, employmentEnd: u.employmentEnd,
        openingOvertimeHours: u.openingOvertimeHours, timeBinding: u.timeBinding, active: u.active, archived: u.archived,
        permissions: u.permissions ?? null, theme: u.theme, dayTemplates: u.dayTemplates ?? null,
        schedules: sch.filter((s) => s.userId === u.id).map((s) => ({ validFrom: s.validFrom, weeklyHours: s.weeklyHours, monthlyHours: s.monthlyHours, workdays: s.workdays, vacationWeekdays: s.vacationWeekdays })),
        entitlements: ent.filter((x) => x.userId === u.id).map((x) => ({ year: x.year, days: x.days, carryover: x.carryover })),
      })),
    };
  }

  if (sections.includes('credentials')) {
    const keys = await db.select().from(apiKeys);
    out.credentials = {
      users: allUsers.map((u) => ({ email: u.email, passwordHash: u.passwordHash, mustChangePassword: u.mustChangePassword })),
      apiKeys: keys.flatMap((k) => (emailById.has(k.createdBy) ? [{ name: k.name, keyHash: k.keyHash, prefix: k.prefix, createdByEmail: emailById.get(k.createdBy)! }] : [])),
    };
  }

  if (sections.includes('masterdata')) {
    const [s] = await db.select().from(settings).where(eq(settings.id, 1));
    const cl = await db.select().from(clients).orderBy(clients.name);
    const sv = await db.select().from(clientServices).orderBy(clientServices.sort);
    const inv = await db.select().from(invoiceSettings).where(eq(invoiceSettings.id, 1));
    const cust = await db.select().from(invoiceCustomers).orderBy(invoiceCustomers.name);
    const isv = await db.select().from(invoiceServices).orderBy(invoiceServices.name);
    const tpl = await db.select().from(invoiceTemplates).orderBy(invoiceTemplates.position);
    const ckey = new Map(cl.map((c) => [c.id, clientKey(c)]));
    const skey = new Map(isv.map((x) => [x.id, serviceKey(x)]));
    out.masterdata = {
      settings: s ? {
        lockedUntil: s.lockedUntil, overtimeStart: s.overtimeStart, pastDaysLimit: s.pastDaysLimit, futureDaysLimit: s.futureDaysLimit, chefBypassLock: s.chefBypassLock, companyName: s.companyName, companyState: s.companyState,
        defaultDay: s.defaultDay, sickNoteAfterDays: s.sickNoteAfterDays, notifyNewRequest: s.notifyNewRequest, notifyDecision: s.notifyDecision, mailSender: s.mailSender,
      } : null,
      companyHolidays: (await db.select().from(companyHolidays).orderBy(companyHolidays.date)).map((h) => ({ date: h.date, name: h.name, half: h.half })),
      clients: cl.map((c) => ({
        kind: c.kind as 'internal' | 'client', number: c.number, name: c.name, active: c.active, source: c.source, ownerEmail: c.ownerId ? emailById.get(c.ownerId) ?? null : null,
        street: c.street, zip: c.zip, city: c.city, country: c.country, email: c.email, phone: c.phone,
        services: sv.filter((x) => x.clientId === c.id).map((x) => ({ name: x.name, sort: x.sort, active: x.active })),
      })),
      invoiceSettings: (inv[0]?.data as Record<string, unknown> | undefined) ?? null,
      invoiceCustomers: cust.map((c) => ({
        number: c.number, name: c.name, contact: c.contact, street: c.street, zip: c.zip, city: c.city, country: c.country, email: c.email, phone: c.phone,
        vatId: c.vatId, leitwegId: c.leitwegId, notes: c.notes, archived: c.archived, clientKey: c.clientId ? ckey.get(c.clientId) ?? null : null,
      })),
      invoiceServices: isv.map((x) => ({
        key: serviceKey(x), name: x.name, description: x.description, area: x.area, kind: x.kind, unit: x.unit, unitPriceCents: x.unitPriceCents, taxRate: x.taxRate, stbvvTable: x.stbvvTable,
        tenthFrom: x.tenthFrom, tenthTo: x.tenthTo, tenthDefault: x.tenthDefault, rateBase: x.rateBase, valueLabel: x.valueLabel, valueMin: x.valueMin, paragraph: x.paragraph,
        source: x.source, standardKey: x.standardKey, active: x.active,
      })),
      // Positionen verweisen auf Leistungen per Id – in der Datei stattdessen per stabilem Schlüssel
      invoiceTemplates: tpl.map((t) => ({
        name: t.name, description: t.description, title: t.title, intro: t.intro, outro: t.outro, discountPct: t.discountPct, discountCents: t.discountCents, position: t.position,
        items: t.items.map((it) => { const { serviceId, ...rest } = it as Record<string, unknown> & { serviceId?: string }; return serviceId && skey.has(serviceId) ? { ...rest, serviceKey: skey.get(serviceId) } : rest; }),
      })),
    };
  }

  if (sections.includes('m365')) {
    const [m] = await db.select().from(m365Integration).where(eq(m365Integration.id, 1));
    let secret: string | null = null;
    if (m?.clientSecretEnc) {
      try { secret = decryptSecret(m.clientSecretEnc); } catch { throw new HttpError(500, 'Das gespeicherte Client-Secret lässt sich nicht entschlüsseln (SECRETS_KEY wurde geändert?). Bitte unter Einstellungen → Office 365 neu eintragen.', 'internal'); }
    }
    out.m365 = m ? { enabled: m.enabled, tenantId: m.tenantId, clientId: m.clientId, mailbox: m.mailbox, clientSecret: secret } : null;
  }
  return out;
}

const norm = (s: string) => s.trim().toLowerCase();
const clientKey = (c: { kind: string; number: string | null; name: string }) => (c.number ? `n:${c.number}` : `${c.kind}:${norm(c.name)}`);
const serviceKey = (x: { standardKey: string | null; name: string }) => (x.standardKey ? `std:${x.standardKey}` : `name:${norm(x.name)}`);

/* ───────────────────────── Import ───────────────────────── */

export type Mode = 'merge' | 'overwrite';
export interface Count { created: number; updated: number; skipped: number }
export interface Report {
  sections: Partial<Record<Section | 'persons.users' | string, Count>>;
  notes: string[];
  /** nach dem Speichern auszuführen (nicht im Probelauf) */
  after: { recalcAbsences: boolean; invalidateSettings: boolean; revoke: string[] };
}
class Rollback extends Error {}

const cnt = (): Count => ({ created: 0, updated: 0, skipped: 0 });
const chunk = <T>(a: T[], n = 200): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

export interface ImportOpts { payload: Payload; sections: Section[]; mode: Mode; actorId: string; dryRun: boolean }

/**
 * Spielt die gewählten Bereiche ein – alles oder nichts (eine Transaktion).
 * Zusammenführen: Vorhandenes bleibt unverändert, Fehlendes wird ergänzt.
 * Überschreiben: Vorhandenes (gleiche E-Mail, Mandantennummer, …) wird durch die Datei ersetzt. Einzeldatensätze (Firmeneinstellungen, Rechnungseinstellungen, Office 365) werden immer ersetzt.
 * Im Probelauf wird alles berechnet und am Ende zurückgerollt.
 */
export async function runImport(db: Db, o: ImportOpts): Promise<Report> {
  const report: Report = { sections: {}, notes: [], after: { recalcAbsences: false, invalidateSettings: false, revoke: [] } };
  const overwrite = o.mode === 'overwrite';
  const want = new Set(o.sections);
  try {
    await db.transaction(async (tx) => {
      const idByEmail = new Map<string, string>();
      for (const u of await tx.select({ id: users.id, email: users.email }).from(users)) idByEmail.set(u.email, u.id);
      const created = new Set<string>(); // E-Mail-Adressen, die in diesem Lauf neu angelegt wurden

      /* Personen */
      if (want.has('persons') && o.payload.persons) {
        const c = (report.sections.persons = cnt());
        for (const u of o.payload.persons.users) {
          const existing = idByEmail.get(u.email);
          const base = {
            name: u.name, role: u.role, state: u.state, employmentStart: u.employmentStart, employmentEnd: u.employmentEnd, openingOvertimeHours: u.openingOvertimeHours,
            timeBinding: u.timeBinding, active: u.active, archived: u.archived, permissions: u.permissions, theme: u.theme, dayTemplates: u.dayTemplates,
          };
          let id: string;
          if (existing) {
            if (!overwrite) { c.skipped++; continue; }
            const self = existing === o.actorId; // die eigene Anmeldung darf der Import nicht aussperren
            await tx.update(users).set(self ? { ...base, role: 'chef' as const, active: true, archived: false } : base).where(eq(users.id, existing));
            id = existing; c.updated++;
            await tx.delete(workSchedules).where(eq(workSchedules.userId, id));
            await tx.delete(vacationEntitlements).where(eq(vacationEntitlements.userId, id));
          } else {
            // ohne eigene Zugangsdaten bekommt die Person ein nicht erratbares Passwort und muss per Aktivierungs-Mail ein eigenes setzen
            const [row] = await tx.insert(users).values({ ...base, email: u.email, passwordHash: await hashPassword(randomBytes(24).toString('base64url')), mustChangePassword: true }).returning({ id: users.id });
            id = row!.id; idByEmail.set(u.email, id); created.add(u.email); c.created++;
          }
          if (u.schedules.length) await tx.insert(workSchedules).values(u.schedules.map((s) => ({ userId: id, ...s })));
          if (u.entitlements.length) await tx.insert(vacationEntitlements).values(u.entitlements.map((x) => ({ userId: id, ...x })));
        }
        report.after.recalcAbsences = true;
        if (c.created) report.notes.push(`${c.created} neue Person(en) ohne Zugangsdaten angelegt – sie können sich erst anmelden, wenn Sie ihnen unter Team → Stammdaten eine Aktivierungs-E-Mail schicken oder ein Passwort setzen (oder den Bereich „Zugänge“ mit importieren).`);
      }

      /* Zugänge */
      if (want.has('credentials') && o.payload.credentials) {
        const c = (report.sections.credentials = cnt());
        for (const u of o.payload.credentials.users) {
          const id = idByEmail.get(u.email);
          if (!id) { c.skipped++; continue; } // Person gibt es nicht (Bereich „Personen“ nicht gewählt)
          if (!overwrite && !created.has(u.email)) { c.skipped++; continue; }
          await tx.update(users).set({ passwordHash: u.passwordHash, mustChangePassword: u.mustChangePassword }).where(eq(users.id, id));
          c.updated++;
          if (!created.has(u.email)) report.after.revoke.push(id); // geändertes Passwort: bestehende Sitzungen beenden
        }
        const have = new Set((await tx.select({ h: apiKeys.keyHash }).from(apiKeys)).map((k) => k.h));
        const ck = (report.sections.apiKeys = cnt());
        for (const k of o.payload.credentials.apiKeys) {
          const by = idByEmail.get(k.createdByEmail);
          if (!by) { ck.skipped++; continue; }
          if (have.has(k.keyHash)) { ck.skipped++; continue; }
          await tx.insert(apiKeys).values({ name: k.name, keyHash: k.keyHash, prefix: k.prefix, createdBy: by }); ck.created++;
        }
      }

      /* Stammdaten */
      if (want.has('masterdata') && o.payload.masterdata) {
        const m = o.payload.masterdata;
        if (m.settings) {
          await tx.insert(settings).values({ id: 1 }).onConflictDoNothing();
          await tx.update(settings).set(m.settings).where(eq(settings.id, 1));
          report.sections.settings = { created: 0, updated: 1, skipped: 0 };
          report.after.invalidateSettings = true; report.after.recalcAbsences = true;
        }
        const ch = (report.sections.holidays = cnt());
        const haveH = new Map((await tx.select().from(companyHolidays)).map((h) => [h.date, h.id]));
        for (const h of m.companyHolidays) {
          const id = haveH.get(h.date);
          if (id) { if (overwrite) { await tx.update(companyHolidays).set({ name: h.name, half: h.half }).where(eq(companyHolidays.id, id)); ch.updated++; } else ch.skipped++; }
          else { await tx.insert(companyHolidays).values(h); ch.created++; }
        }

        // Mandanten und ihre Leistungen
        const cc = (report.sections.clients = cnt()); const cs = (report.sections.clientServices = cnt());
        const existing = await tx.select().from(clients);
        const clientId = new Map(existing.map((c) => [clientKey(c), c.id]));
        const haveSvc = new Map<string, { id: string }>();
        for (const s of await tx.select().from(clientServices)) haveSvc.set(`${s.clientId}|${norm(s.name)}`, { id: s.id });
        const fresh: { key: string; row: typeof clients.$inferInsert; services: (typeof m.clients)[number]['services'] }[] = [];
        for (const c of m.clients) {
          const key = clientKey(c);
          const ownerId = c.ownerEmail ? idByEmail.get(c.ownerEmail.toLowerCase()) ?? null : null;
          const fields = { name: c.name, active: c.active, source: c.source, ownerId, street: c.street, zip: c.zip, city: c.city, country: c.country, email: c.email, phone: c.phone };
          const id = clientId.get(key);
          if (id) {
            if (overwrite) { await tx.update(clients).set(c.kind === 'internal' ? { ...fields, name: undefined } : fields).where(eq(clients.id, id)); cc.updated++; } else cc.skipped++;
            for (const s of c.services) {
              const sid = haveSvc.get(`${id}|${norm(s.name)}`);
              if (sid) { if (overwrite) { await tx.update(clientServices).set({ sort: s.sort, active: s.active }).where(eq(clientServices.id, sid.id)); cs.updated++; } else cs.skipped++; }
              else { await tx.insert(clientServices).values({ clientId: id, name: s.name, sort: s.sort, active: s.active }); cs.created++; }
            }
          } else fresh.push({ key, row: { kind: c.kind, number: c.number, ...fields }, services: c.services });
        }
        for (const part of chunk(fresh)) {
          const rows = await tx.insert(clients).values(part.map((f) => f.row)).returning({ id: clients.id });
          const svc: (typeof clientServices.$inferInsert)[] = [];
          rows.forEach((r, i) => { clientId.set(part[i]!.key, r.id); for (const s of part[i]!.services) svc.push({ clientId: r.id, name: s.name, sort: s.sort, active: s.active }); });
          cc.created += rows.length; cs.created += svc.length;
          for (const sp of chunk(svc, 500)) await tx.insert(clientServices).values(sp);
        }

        // Rechnungseinstellungen (ein Datensatz)
        if (m.invoiceSettings) {
          await tx.insert(invoiceSettings).values({ id: 1, data: m.invoiceSettings }).onConflictDoUpdate({ target: invoiceSettings.id, set: { data: m.invoiceSettings, updatedAt: new Date() } });
          report.sections.invoiceSettings = { created: 0, updated: 1, skipped: 0 };
        }

        // Rechnungs-Leistungskatalog (vor den Vorlagen, weil diese darauf verweisen)
        const cv = (report.sections.invoiceServices = cnt());
        const svcIdByKey = new Map<string, string>();
        const existingSvc = await tx.select().from(invoiceServices);
        for (const x of existingSvc) svcIdByKey.set(serviceKey(x), x.id);
        for (const x of m.invoiceServices) {
          const { key, ...f } = x;
          const id = svcIdByKey.get(key);
          if (id) { if (overwrite) { await tx.update(invoiceServices).set(f).where(eq(invoiceServices.id, id)); cv.updated++; } else cv.skipped++; }
          else { const [r] = await tx.insert(invoiceServices).values(f).returning({ id: invoiceServices.id }); svcIdByKey.set(key, r!.id); cv.created++; }
        }

        // Rechnungskunden
        const cu = (report.sections.invoiceCustomers = cnt());
        const existingCust = await tx.select().from(invoiceCustomers);
        const custKey = (c: { number: string; name: string }) => `${norm(c.number)}|${norm(c.name)}`;
        const custId = new Map(existingCust.map((c) => [custKey(c), c.id]));
        const linked = new Set(existingCust.flatMap((c) => (c.clientId ? [c.clientId] : [])));
        for (const c of m.invoiceCustomers) {
          const { clientKey: ck, ...f } = c;
          let link = ck ? clientId.get(ck) ?? null : null;
          const id = custId.get(custKey(c));
          if (link && linked.has(link) && !(id && existingCust.find((e) => e.id === id)?.clientId === link)) link = null; // ein Mandant gehört höchstens zu einem Kunden
          if (id) { if (overwrite) { await tx.update(invoiceCustomers).set({ ...f, ...(link ? { clientId: link } : {}) }).where(eq(invoiceCustomers.id, id)); cu.updated++; } else cu.skipped++; }
          else { await tx.insert(invoiceCustomers).values({ ...f, clientId: link }); cu.created++; }
          if (link) linked.add(link);
        }

        // Rechnungsvorlagen
        const ct = (report.sections.invoiceTemplates = cnt());
        const haveT = new Map((await tx.select({ id: invoiceTemplates.id, name: invoiceTemplates.name }).from(invoiceTemplates)).map((t) => [norm(t.name), t.id]));
        for (const t of m.invoiceTemplates) {
          const items = t.items.map((it) => { const { serviceKey: sk, ...rest } = it as Record<string, unknown> & { serviceKey?: string }; const sid = sk ? svcIdByKey.get(sk) : undefined; return sid ? { ...rest, serviceId: sid } : rest; });
          const f = { name: t.name, description: t.description, title: t.title, intro: t.intro, outro: t.outro, discountPct: t.discountPct, discountCents: t.discountCents, position: t.position, items };
          const id = haveT.get(norm(t.name));
          if (id) { if (overwrite) { await tx.update(invoiceTemplates).set(f).where(eq(invoiceTemplates.id, id)); ct.updated++; } else ct.skipped++; }
          else { await tx.insert(invoiceTemplates).values(f); ct.created++; }
        }
      }

      /* Office 365 */
      if (want.has('m365') && o.payload.m365) {
        const m = o.payload.m365;
        const values = {
          // Der Abgleich bleibt nach dem Import AUS: sonst würden Termine doppelt im Kalender landen, wenn die alte Installation noch läuft
          enabled: false, tenantId: m.tenantId, clientId: m.clientId, mailbox: m.mailbox,
          clientSecretEnc: m.clientSecret ? encryptSecret(m.clientSecret) : null, lastError: null,
        };
        await tx.insert(m365Integration).values({ id: 1, ...values }).onConflictDoUpdate({ target: m365Integration.id, set: values });
        report.sections.m365 = { created: 0, updated: 1, skipped: 0 };
        report.notes.push(m.enabled
          ? 'Office 365: Zugangsdaten übernommen, der Kalenderabgleich ist aber AUS. Bitte unter Einstellungen → Office 365 testen und erst einschalten, wenn die alte Installation nicht mehr denselben Kalender beschreibt (sonst entstehen doppelte Termine).'
          : 'Office 365: Zugangsdaten übernommen (Abgleich war auch in der Quelle aus).');
      }

      if (o.dryRun) throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return report;
}
