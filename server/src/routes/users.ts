import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { absences, passwordResets, timeEntries, users, vacationEntitlements, workSchedules } from '../db/schema.js';
import { hashPassword, isPrivileged, requireRole, revokeSessions, tokenFromRequest } from '../lib/auth.js';
import { prorateForExit, recalcAbsenceDays, resolveEntitlement } from '../lib/services.js';
import { localDate } from '../lib/dates.js';
import { effectiveState, getSettings } from '../lib/settings.js';
import { STATE_CODES } from '../lib/holidays.js';
import { dateStr, HttpError, uuid } from '../lib/http.js';
import { queueUserSync } from '../lib/m365.js';
import { activationMail, appBase, mailReady, passwordChangedMail, queueMail } from '../lib/mail.js';
import { normalizeWorkdays, scheduleOn, workdaysLabel } from '../lib/schedule.js';

const publicCols = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  state: users.state,
  employmentStart: users.employmentStart,
  employmentEnd: users.employmentEnd,
  openingOvertimeHours: users.openingOvertimeHours,
  timeBinding: users.timeBinding,
  active: users.active,
  archived: users.archived,
};

const userBody = z.object({
  email: z.string().email().transform((s) => s.toLowerCase()),
  name: z.string().min(1),
  role: z.enum(['chef', 'ma']),
  /** null = wie die Firma */
  state: z.enum(STATE_CODES as [string, ...string[]]).nullable(),
  employmentStart: dateStr,
  /** Vertragsende; null = unbefristet */
  employmentEnd: dateStr.nullable(),
  openingOvertimeHours: z.number().min(-10000).max(10000),
  /** false = ohne Zeitbindung (z. B. Provision): keine Überstunden, Zeiten werden trotzdem erfasst */
  timeBinding: z.boolean(),
  active: z.boolean(),
  archived: z.boolean(),
});
const weekly = z.number().min(0).max(80);
const monthly = z.number().min(0).max(300);
/** Sollzeit: genau eines von beiden – pro Woche oder pro Monat */
const oneBasis = <T extends { weeklyHours?: number | null; monthlyHours?: number | null }>(x: T) => (x.weeklyHours == null) !== (x.monthlyHours == null);
const basisMsg = 'Bitte entweder Wochenstunden oder Monatsstunden angeben (nicht beides).';
/** Arbeitstage als Ziffern 1 (Mo) … 7 (So), z. B. '2345' = Di–Fr; Standard Mo–Fr */
const workdaysField = z.string().regex(/^[1-7]{0,7}$/, 'Arbeitstage: Ziffern 1 (Mo) bis 7 (So), z. B. 2345; leer = arbeitet nie').transform(normalizeWorkdays);
/** Urlaubs-Wochentage (z. B. 12345 = 5-Tage-Woche); leer/null = wie die Arbeitstage */
const vacationWeekdaysField = workdaysField.nullish().transform((v) => v || null);
const scheduleItem = z.object({ validFrom: dateStr, weeklyHours: weekly.nullish(), monthlyHours: monthly.nullish(), workdays: workdaysField.optional(), vacationWeekdays: vacationWeekdaysField }).refine(oneBasis, basisMsg);

export function userRoutes(db: Db) {
  const withHours = async <T extends { id: string; state: string | null }>(rows: T[]) => {
    const cs = await getSettings(db);
    const all = await db.select().from(workSchedules);
    const today = localDate(new Date(), config.timezone);
    return rows.map((u) => {
      const cur = scheduleOn(all.filter((s) => s.userId === u.id), today);
      return { ...u, effectiveState: effectiveState(u.state, cs), weeklyHours: cur?.weeklyHours ?? null, monthlyHours: cur?.monthlyHours ?? null, workdays: cur?.workdays ?? '12345', vacationWeekdays: cur?.vacationWeekdays ?? null, vacationWeekdaysLabel: cur?.vacationWeekdays ? workdaysLabel(cur.vacationWeekdays) : null, workdaysLabel: workdaysLabel(cur?.workdays) };
    });
  };

  const ensureUser = async (id: string) => {
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, id));
    if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
  };

  /**
   * Es muss immer mindestens ein aktiver Chef bleiben: Wer als einziger aktiver Chef gelöscht, archiviert, deaktiviert oder
   * zum Mitarbeiter gemacht würde, wird abgelehnt. Die Chef-Zeilen werden gesperrt, damit sich zwei gleichzeitige Änderungen nicht überholen.
   */
  const assertChefRemains = async (tx: Pick<Db, 'select'>, id: string, stillChef: (cur: { role: string; active: boolean; archived: boolean }) => boolean) => {
    const chefs = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, 'chef'), eq(users.active, true), eq(users.archived, false))).for('update');
    const target = chefs.find((c) => c.id === id);
    if (!target) return; // war kein aktiver Chef: nichts zu schützen
    const [cur] = await tx.select({ role: users.role, active: users.active, archived: users.archived }).from(users).where(eq(users.id, id));
    if (cur && !stillChef(cur) && chefs.length <= 1) throw new HttpError(409, 'Mindestens ein aktiver Chef muss bleiben. Mach zuerst jemand anderen zum Chef.', 'last_chef');
  };

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    app.get('/users', async (req) => {
      const rows = await withHours(await db.select(publicCols).from(users).orderBy(users.name));
      // MA sehen von Kollegen nur Namen (für den Teamkalender)
      if (!isPrivileged(req.user!))
        return rows.map((u) => (u.id === req.user!.id ? u : { id: u.id, name: u.name, active: u.active, archived: u.archived })); // Vertragsende sehen nur Leitung und die Person selbst
      return rows;
    });

    /**
     * Arbeitstage aller aktiven Benutzer (nur die Wochentage, keine Stunden) – für Kalenderanzeigen wie „arbeitet nicht“.
     * Für alle angemeldeten Benutzer lesbar (Teamkalender).
     */
    app.get('/users/workdays', async () => {
      const act = new Set((await db.select({ id: users.id }).from(users).where(eq(users.archived, false))).map((u) => u.id));
      const rows = (await db.select().from(workSchedules).orderBy(workSchedules.validFrom)).filter((r) => act.has(r.userId));
      const out = new Map<string, { validFrom: string; workdays: string; vacationWeekdays: string | null }[]>();
      for (const r of rows) out.set(r.userId, [...(out.get(r.userId) ?? []), { validFrom: r.validFrom, workdays: r.workdays, vacationWeekdays: r.vacationWeekdays }]);
      return [...out.entries()].map(([userId, schedule]) => ({ userId, schedule }));
    });

    /** Aktivierungs-Link (7 Tage, einmalig) per E-Mail; frühere offene Links werden ungültig */
    const sendActivation = async (u: { id: string; name: string; email: string }, origin?: string) => {
      if (!(await mailReady(db))) throw new HttpError(400, 'Der E-Mail-Versand ist nicht eingerichtet (Einstellungen → Benachrichtigungen bzw. Office 365). Bitte stattdessen ein Passwort selbst setzen und persönlich mitteilen.', 'validation');
      const base = await appBase(db, origin);
      if (!base) throw new HttpError(400, 'Es ist keine App-Adresse eingestellt (Einstellungen → Benachrichtigungen).', 'validation');
      await db.update(passwordResets).set({ usedAt: new Date() }).where(and(eq(passwordResets.userId, u.id), isNull(passwordResets.usedAt)));
      const token = randomBytes(32).toString('base64url');
      await db.insert(passwordResets).values({ id: createHash('sha256').update(token).digest('hex'), userId: u.id, expiresAt: new Date(Date.now() + 7 * 24 * 3600_000) });
      queueMail(db, activationMail(u.name, `${base}/passwort-zuruecksetzen?token=${token}`, u.email));
    };

    /** Aktivierungs-E-Mail (neu) senden: die Person legt damit selbst ihr Passwort fest */
    app.post('/users/:id/activation', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const [u] = await db.select({ id: users.id, name: users.name, email: users.email, active: users.active, archived: users.archived }).from(users).where(eq(users.id, id));
      if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
      if (u.archived || !u.active) throw new HttpError(409, 'Das Konto ist inaktiv. Bitte zuerst auf „Aktiv“ stellen und speichern.', 'conflict');
      await sendActivation(u, req.headers.origin as string | undefined);
      return { ok: true, sentTo: u.email };
    });

    app.post('/users', { preHandler: requireRole('chef') }, async (req, reply) => {
      const { password, sendActivation: invite, weeklyHours, monthlyHours, vacationDays, workdays, vacationWeekdays, ...rest } = userBody
        .partial({ active: true, archived: true, openingOvertimeHours: true, employmentEnd: true, timeBinding: true })
        .extend({ password: z.string().min(10, 'Mindestens 10 Zeichen').optional(), sendActivation: z.boolean().optional(), weeklyHours: weekly.nullish(), monthlyHours: monthly.nullish(), workdays: workdaysField.optional(), vacationWeekdays: vacationWeekdaysField, vacationDays: z.number().min(0).max(366).default(30) })
        .refine((b) => !(b.weeklyHours != null && b.monthlyHours != null), basisMsg)
        .parse(req.body);
      if (rest.employmentEnd && rest.employmentEnd < rest.employmentStart) throw new HttpError(400, 'Das Vertragsende liegt vor dem Eintrittsdatum', 'validation');
      if (!password && !invite) throw new HttpError(400, 'Bitte ein Passwort festlegen oder die Aktivierungs-E-Mail senden.', 'validation');
      if (invite && !(await mailReady(db))) throw new HttpError(400, 'Der E-Mail-Versand ist nicht eingerichtet. Bitte ein Passwort festlegen und persönlich mitteilen.', 'validation');
      let created;
      try {
        // ohne Passwort: zufälliges, unbekanntes Passwort – angemeldet wird erst nach der Aktivierung
        [created] = await db.insert(users).values({ ...rest, passwordHash: await hashPassword(password ?? randomBytes(24).toString('base64url')) }).returning(publicCols);
      } catch (e) {
        if (/unique|duplicate/i.test(String((e as Error).message) + String((e as { cause?: Error }).cause?.message))) throw new HttpError(409, 'Diese E-Mail-Adresse ist bereits vergeben', 'email_taken');
        throw e;
      }
      await db.insert(workSchedules).values({ userId: created!.id, validFrom: rest.employmentStart, workdays: workdays ?? '12345', vacationWeekdays: vacationWeekdays ?? null, ...(monthlyHours != null ? { weeklyHours: null, monthlyHours } : { weeklyHours: weeklyHours ?? 40, monthlyHours: null }) });
      // Urlaubsanspruch für das laufende Jahr (später je Jahr anpassbar)
      await db.insert(vacationEntitlements).values({ userId: created!.id, year: Number(localDate(new Date(), config.timezone).slice(0, 4)), days: vacationDays });
      if (invite) await sendActivation(created!, req.headers.origin as string | undefined);
      return reply.code(201).send((await withHours([created!]))[0]);
    });

    /**
     * Ein Speichern für alles, was zu einem Mitarbeiter gehört: Stammdaten, Sollzeit-Verlauf (vollständige Liste)
     * und Urlaubsansprüche je Jahr – alles in einer Transaktion (ganz oder gar nicht).
     */
    app.patch('/users/:id', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { password, schedules, entitlements, ...rest } = userBody
        .partial()
        .extend({
          password: z.string().min(10).optional(),
          schedules: z
            .array(scheduleItem)
            .min(1, 'Mindestens ein Sollzeit-Eintrag nötig')
            .refine((l) => new Set(l.map((x) => x.validFrom)).size === l.length, 'Jedes Datum darf im Sollzeit-Verlauf nur einmal vorkommen')
            .optional(),
          entitlements: z
            .array(z.object({ year: z.number().int().min(2000).max(2100), days: z.number().min(0).max(366), carryover: z.number().min(0).max(366).default(0) }))
            .refine((l) => new Set(l.map((x) => x.year)).size === l.length, 'Jedes Jahr darf nur einmal vorkommen')
            .optional(),
        })
        .parse(req.body);

      // Archivierte können sich nicht anmelden: archivieren setzt automatisch auf inaktiv
      if (rest.employmentEnd !== undefined || rest.employmentStart !== undefined) {
        const [cur] = await db.select({ s: users.employmentStart, e: users.employmentEnd }).from(users).where(eq(users.id, id));
        const start = rest.employmentStart ?? cur?.s;
        const end = rest.employmentEnd !== undefined ? rest.employmentEnd : cur?.e;
        if (start && end && end < start) throw new HttpError(400, 'Das Vertragsende liegt vor dem Eintrittsdatum', 'validation');
      }
      if (password && id === req.user!.id) throw new HttpError(400, 'Das eigene Passwort bitte unter „Passwort ändern“ setzen (mit dem aktuellen Passwort).', 'validation');
      const byOther = !!password; // Passwort durch Admin/Chef gesetzt: nur zur ersten Anmeldung, die Person ändert es danach selbst
      const set = { ...rest, ...(rest.archived === true ? { active: false } : {}), ...(password ? { passwordHash: await hashPassword(password), ...(byOther ? { mustChangePassword: true } : {}) } : {}) };
      if (rest.email) {
        const [clash] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, rest.email), ne(users.id, id)));
        if (clash) throw new HttpError(409, 'Diese E-Mail-Adresse ist bereits vergeben', 'email_taken');
      }
      const u = await db.transaction(async (tx) => {
        await assertChefRemains(tx, id, () => (rest.role ?? 'chef') === 'chef' && rest.active !== false && rest.archived !== true);
        const [row] = Object.keys(set).length
          ? await tx.update(users).set(set).where(eq(users.id, id)).returning(publicCols)
          : await tx.select(publicCols).from(users).where(eq(users.id, id));
        if (!row) throw new HttpError(404, 'Benutzer nicht gefunden');
        if (schedules) {
          await tx.delete(workSchedules).where(eq(workSchedules.userId, id));
          await tx.insert(workSchedules).values(schedules.map((x) => ({ userId: id, validFrom: x.validFrom, weeklyHours: x.weeklyHours ?? null, monthlyHours: x.monthlyHours ?? null, workdays: x.workdays ?? '12345', vacationWeekdays: x.vacationWeekdays ?? null })));
        }
        for (const e of entitlements ?? [])
          await tx
            .insert(vacationEntitlements)
            .values({ userId: id, ...e })
            .onConflictDoUpdate({ target: [vacationEntitlements.userId, vacationEntitlements.year], set: { days: e.days, carryover: e.carryover } });
        return row;
      });
      if (schedules) await recalcAbsenceDays(db); // andere Arbeitstage = andere Urlaubstage
      if (password) await revokeSessions(db, id, id === req.user!.id ? tokenFromRequest(req) : undefined); // neues Passwort: alte Sitzungen beenden
      if (byOther && u && (await mailReady(db))) { // die Person erfährt, dass ihr Passwort geändert wurde (das Passwort selbst steht nie in der Mail)
        const base = await appBase(db, req.headers.origin as string | undefined);
        if (base) queueMail(db, passwordChangedMail(u.name, req.user!.name, base, u.email));
      }
      if (rest.state !== undefined) await recalcAbsenceDays(db); // anderes Bundesland = andere Feiertage = andere Urlaubstage
      if (rest.name) queueUserSync(db, id); // Termine im Office-365-Kalender tragen den Namen
      return (await withHours([u]))[0];
    });

    // Sollzeit-Verlauf (Wochenstunden mit Gültigkeitsbeginn)
    app.get('/users/:id/schedules', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      if (id !== req.user!.id && !isPrivileged(req.user!)) throw new HttpError(403, 'Keine Berechtigung');
      return db.select().from(workSchedules).where(eq(workSchedules.userId, id)).orderBy(workSchedules.validFrom);
    });

    app.put('/users/:id/schedules/:validFrom', { preHandler: requireRole('chef') }, async (req) => {
      const { id, validFrom } = z.object({ id: uuid, validFrom: dateStr }).parse(req.params);
      const b = z.object({ weeklyHours: weekly.nullish(), monthlyHours: monthly.nullish(), workdays: workdaysField.optional(), vacationWeekdays: vacationWeekdaysField.optional() }).refine(oneBasis, basisMsg).parse(req.body);
      await ensureUser(id);
      const weeklyHours = b.weeklyHours ?? null;
      const monthlyHours = b.monthlyHours ?? null;
      const [row] = await db
        .insert(workSchedules)
        .values({ userId: id, validFrom, weeklyHours, monthlyHours, workdays: b.workdays ?? '12345', vacationWeekdays: b.vacationWeekdays ?? null })
        .onConflictDoUpdate({ target: [workSchedules.userId, workSchedules.validFrom], set: { weeklyHours, monthlyHours, ...(b.workdays !== undefined ? { workdays: b.workdays } : {}), ...(b.vacationWeekdays !== undefined ? { vacationWeekdays: b.vacationWeekdays } : {}) } })
        .returning();
      await recalcAbsenceDays(db);
      return row;
    });

    /**
     * Mitarbeiter endgültig löschen – samt Zeiten, Abwesenheiten, Sollzeiten und Ansprüchen.
     * Wo der Mitarbeiter bei anderen als „erfasst/entschieden von“ steht, wird der Verweis entfernt.
     * Auch sich selbst oder andere Chefs, solange mindestens ein aktiver Chef bleibt. Wer nur nicht mehr arbeitet, wird besser deaktiviert.
     */
    app.delete('/users/:id', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      await ensureUser(id);
      await db.transaction(async (tx) => {
        await assertChefRemains(tx, id, () => false);
        await tx.update(timeEntries).set({ createdBy: null }).where(eq(timeEntries.createdBy, id));
        await tx.update(timeEntries).set({ updatedBy: null }).where(eq(timeEntries.updatedBy, id));
        await tx.update(absences).set({ decidedBy: null }).where(eq(absences.decidedBy, id));
        await tx.update(absences).set({ sickNoteConfirmedBy: null }).where(eq(absences.sickNoteConfirmedBy, id));
        await tx.delete(timeEntries).where(eq(timeEntries.userId, id));
        await tx.delete(absences).where(eq(absences.userId, id)); // Kalender-Zuordnungen fallen per Cascade mit
        await tx.delete(users).where(eq(users.id, id)); // Sitzungen, Sollzeiten, Ansprüche per Cascade
      });
      return { ok: true };
    });

    app.delete('/users/:id/schedules/:validFrom', { preHandler: requireRole('chef') }, async (req) => {
      const { id, validFrom } = z.object({ id: uuid, validFrom: dateStr }).parse(req.params);
      const rows = await db.select().from(workSchedules).where(eq(workSchedules.userId, id));
      if (rows.length <= 1) throw new HttpError(400, 'Mindestens ein Sollzeit-Eintrag muss bestehen bleiben', 'last_schedule');
      await db.delete(workSchedules).where(and(eq(workSchedules.userId, id), eq(workSchedules.validFrom, validFrom)));
      await recalcAbsenceDays(db);
      return { ok: true };
    });

    // Urlaubsanspruch je Jahr
    app.get('/users/:id/entitlements', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      if (id !== req.user!.id && !isPrivileged(req.user!)) throw new HttpError(403, 'Keine Berechtigung');
      const rows = await db.select().from(vacationEntitlements).where(eq(vacationEntitlements.userId, id)).orderBy(vacationEntitlements.year);
      // Fehlende Jahre bis zum laufenden Jahr werden automatisch fortgeschrieben (auto = true, nicht gespeichert)
      const out: (typeof rows[number] & { auto: boolean; proratedDays?: number })[] = rows.map((r) => ({ ...r, auto: false }));
      const first = rows[0]?.year;
      if (first != null) {
        const last = Number(localDate(new Date(), config.timezone).slice(0, 4)); // nur bis zum laufenden Jahr listen; spätere Jahre rechnen bei Bedarf
        for (let y = first + 1; y <= last; y++) {
          if (rows.some((r) => r.year === y)) continue;
          const e = await resolveEntitlement(db, id, y);
          if (e) out.push({ userId: id, year: y, days: e.proratedFrom ?? e.days, carryover: e.carryover, auto: true, ...(e.proratedFrom != null ? { proratedDays: e.days } : {}) });
        }
      }
      // Austrittsjahr (Vertragsende): zusätzlich der anteilige Anspruch, `days` bleibt der Jahresanspruch
      const [who] = await db.select({ end: users.employmentEnd }).from(users).where(eq(users.id, id));
      if (who?.end) for (const r of out) if (r.year === Number(who.end.slice(0, 4)) && r.proratedDays == null) r.proratedDays = prorateForExit(r.days, who.end);
      return out.sort((a, b) => a.year - b.year);
    });

    app.put('/users/:id/entitlements/:year', { preHandler: requireRole('chef') }, async (req) => {
      const { id, year } = z.object({ id: uuid, year: z.coerce.number().int().min(2000).max(2100) }).parse(req.params);
      const body = z.object({ days: z.number().min(0).max(366), carryover: z.number().min(0).max(366).default(0) }).parse(req.body);
      await ensureUser(id);
      const [row] = await db
        .insert(vacationEntitlements)
        .values({ userId: id, year, ...body })
        .onConflictDoUpdate({ target: [vacationEntitlements.userId, vacationEntitlements.year], set: body })
        .returning();
      return row;
    });

    app.delete('/users/:id/entitlements/:year', { preHandler: requireRole('chef') }, async (req) => {
      const { id, year } = z.object({ id: uuid, year: z.coerce.number() }).parse(req.params);
      await db.delete(vacationEntitlements).where(and(eq(vacationEntitlements.userId, id), eq(vacationEntitlements.year, year)));
      return { ok: true };
    });
  };
}
