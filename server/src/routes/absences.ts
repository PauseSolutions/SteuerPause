import { appBase, chefRecipients, decisionMail, newRequestMail, queueMail } from '../lib/mail.js';
import { archivedIds } from '../lib/archive.js';
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { absences, companyHolidays, users } from '../db/schema.js';
import { isPrivileged, requireRole } from '../lib/auth.js';
import { dateStr, HttpError, queryBool, uuid } from '../lib/http.js';
import { addDays, fmt, holidaysFor, isoWeekday, parseDate } from '../lib/holidays.js';
import { workdaysLabel } from '../lib/schedule.js';
import { queueAbsenceSync } from '../lib/m365.js';
import { effectiveState, getSettings } from '../lib/settings.js';
import { sickPeriods, sickNoteRequired, withSickInfo } from '../lib/sick.js';
import { assertNoOverlap, carveOutAbsences, countAbsenceDays, lookupForType, overlappingAbsenceDays, vacationBalance } from '../lib/services.js';

const cols = {
  id: absences.id,
  userId: absences.userId,
  userName: users.name,
  type: absences.type,
  startDate: absences.startDate,
  endDate: absences.endDate,
  halfDay: absences.halfDay,
  days: absences.days,
  status: absences.status,
  note: absences.note,
  decidedAt: absences.decidedAt,
  decisionNote: absences.decisionNote,
  createdAt: absences.createdAt,
};

/** Anträge einer Person nacheinander prüfen und speichern (verhindert Überbuchung bei gleichzeitigem Absenden) */
const locks = new Map<string, Promise<unknown>>();
function withUserLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, run);
  void run.finally(() => { if (locks.get(key) === run) locks.delete(key); }).catch(() => {});
  return run;
}

const yearOf = (d: string) => Number(d.slice(0, 4));

export function absenceRoutes(db: Db) {
  const base = () => db.select(cols).from(absences).innerJoin(users, eq(users.id, absences.userId));

  /** Neuer Antrag → E-Mail an die Teamleitung (wenn eingeschaltet) */
  const notifyNewRequest = async (a: typeof absences.$inferSelect, userName: string, origin?: string) => {
    if (!(await getSettings(db)).notifyNewRequest) return;
    const base = await appBase(db, origin);
    if (!base) return;
    for (const c of await chefRecipients(db, a.userId))
      queueMail(db, newRequestMail({ userName, type: a.type, startDate: a.startDate, endDate: a.endDate, days: a.days, halfDay: a.halfDay, note: a.note }, `${base}/genehmigungen`, c.email, c.name));
  };

  return async (app: FastifyInstance) => {
    app.addHook('preHandler', requireRole());

    /** Eigene Anträge; Leitung kann alle bzw. nach Status/Benutzer filtern */
    app.get('/absences', async (req) => {
      const q = z
        .object({
          year: z.coerce.number().int().optional(),
          status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
          userId: uuid.optional(),
          all: queryBool.optional(),
        })
        .parse(req.query);
      const me = req.user!;
      const priv = isPrivileged(me);
      const conds = [
        priv && q.all ? undefined : eq(absences.userId, priv && q.userId ? q.userId : me.id),
        priv && q.all && q.userId ? eq(absences.userId, q.userId) : undefined,
        q.status ? eq(absences.status, q.status) : undefined,
        q.year ? gte(absences.endDate, `${q.year}-01-01`) : undefined,
        q.year ? lte(absences.startDate, `${q.year}-12-31`) : undefined,
      ];
      const all = await base().where(and(...conds)).orderBy(desc(absences.startDate));
      const gone = priv && q.all && !q.userId ? await archivedIds(db) : new Set<string>(); // Sammelliste ohne Archivierte
      const rows = all.filter((r) => !gone.has(r.userId));
      return withSickInfo(db, rows, await getSettings(db), me);
    });

    /** Teamkalender: alle genehmigten/beantragten Abwesenheiten; Krankheit wird Kollegen gegenüber nur als „abwesend“ gezeigt (Typ „other“) */
    app.get('/absences/team', async (req) => {
      const q = z.object({ from: dateStr, to: dateStr }).parse(req.query);
      let rows = await base()
        .where(
          and(
            inArray(absences.status, ['pending', 'approved']),
            lte(absences.startDate, q.to),
            gte(absences.endDate, q.from),
          ),
        )
        .orderBy(absences.startDate);
      const gone = await archivedIds(db);
      rows = rows.filter((r) => !gone.has(r.userId));
      // Den Krankschreibungs-Status sieht nur der Chef bzw. die Person selbst
      const withInfo = await withSickInfo(db, rows, await getSettings(db), req.user!);
      const me = req.user!;
      return withInfo.map((r) => ({
        id: r.id,
        userId: r.userId,
        userName: r.userName,
        startDate: r.startDate,
        endDate: r.endDate,
        halfDay: r.halfDay,
        status: r.status,
        // Kollegen sehen Krankheit nicht – für sie ist es nur „abwesend“ (Chef und die Person selbst sehen die Art)
        type: r.type === 'sick' && me.role !== 'chef' && r.userId !== me.id ? 'other' : r.type,
        sickNote: r.sickNote,
      }));
    });

    /** Chef: Krankheitsphasen, für die eine Krankschreibung nötig ist, aber noch nicht bestätigt wurde */
    app.get('/absences/sick-notes', { preHandler: requireRole('chef') }, async () => {
      const s = await getSettings(db);
      const gone = await archivedIds(db);
      const periods = (await sickPeriods(db)).filter((p) => sickNoteRequired(s, p) && !p.confirmed && !gone.has(p.userId));
      const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
      return periods
        .sort((a, b) => b.start.localeCompare(a.start))
        .map((p) => ({ absenceId: p.ids[0]!, userId: p.userId, userName: names.get(p.userId) ?? '', start: p.start, end: p.end, calendarDays: p.calendarDays, afterDays: s.sickNoteAfterDays }));
    });

    /** Chef bestätigt (oder widerruft), dass die Krankschreibung vorliegt – gilt für die ganze Krankheitsphase */
    app.post('/absences/:id/sick-note', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const { received } = z.object({ received: z.boolean() }).parse(req.body);
      const [a] = await db.select().from(absences).where(eq(absences.id, id));
      if (!a || a.type !== 'sick') throw new HttpError(404, 'Krankmeldung nicht gefunden');
      const period = (await sickPeriods(db, [a.userId])).find((p) => p.ids.includes(id));
      if (!period) throw new HttpError(409, 'Die Krankmeldung ist nicht mehr aktiv', 'sick_note_inactive');
      await db
        .update(absences)
        .set(received ? { sickNoteConfirmedAt: new Date(), sickNoteConfirmedBy: req.user!.id } : { sickNoteConfirmedAt: null, sickNoteConfirmedBy: null })
        .where(inArray(absences.id, period.ids));
      return { ok: true, absences: period.ids.length };
    });

    app.get('/absences/balance', async (req) => {
      const q = z.object({ year: z.coerce.number().int(), userId: uuid.optional() }).parse(req.query);
      if (q.userId && q.userId !== req.user!.id && !isPrivileged(req.user!)) throw new HttpError(403, 'Keine Berechtigung');
      return vacationBalance(db, q.userId ?? req.user!.id, q.year);
    });

    /**
     * Berechnet die Arbeitstage, ohne etwas zu speichern (Live-Vorschau im Formular) –
     * inkl. der Feiertage/freien Tage im Zeitraum, die nicht mitgezählt werden.
     */
    app.get('/absences/preview', async (req) => {
      const q = z
        .object({ from: dateStr, to: dateStr, halfDay: queryBool.default(false), userId: uuid.optional(), type: z.enum(['vacation', 'sick', 'other']).default('vacation') })
        .parse(req.query);
      if (q.userId && q.userId !== req.user!.id && !isPrivileged(req.user!)) throw new HttpError(403, 'Keine Berechtigung');
      const [target] = await db.select({ state: users.state }).from(users).where(eq(users.id, q.userId ?? req.user!.id));
      if (!target) throw new HttpError(404, 'Benutzer nicht gefunden');
      const state = effectiveState(target.state, await getSettings(db));
      const previewUid = q.userId ?? req.user!.id;
      const wd = await lookupForType(db, previewUid, q.type); // Teilzeit: nur die eigenen Arbeitstage zählen; Urlaub auf die Urlaubs-Wochentage
      const days = await countAbsenceDays(db, state, q.from, q.to, q.halfDay, wd);
      const isWorkday = (date: string) => wd(date).has(isoWeekday(parseDate(date)));
      const skipped: { date: string; name: string }[] = [];
      const end = parseDate(q.to);
      const years = new Set<number>();
      for (let d = parseDate(q.from); d <= end; d = addDays(d, 1)) years.add(d.getUTCFullYear());
      for (const y of years)
        for (const h of holidaysFor(y, state))
          if (h.date >= q.from && h.date <= q.to && isWorkday(h.date)) skipped.push(h);
      const company = await db.select().from(companyHolidays);
      const halves: { date: string; name: string }[] = []; // betrieblich halbe Tage: zählen 0,5 Tage
      for (const c of company)
        if (c.date >= q.from && c.date <= q.to && isWorkday(c.date)) {
          if (!c.half) skipped.push({ date: c.date, name: c.name });
          else if (!skipped.some((s) => s.date === c.date)) halves.push({ date: c.date, name: c.name });
        }
      skipped.sort((a, b) => a.date.localeCompare(b.date));
      const calendarDays = Math.round((end.getTime() - parseDate(q.from).getTime()) / 86_400_000) + 1;
      const overlapDays = await overlappingAbsenceDays(db, q.userId ?? req.user!.id, state, q.from, q.to);
      const wdStr = [...wd(q.from)].sort().join('');
      return { days, calendarDays, holidays: skipped, halfDays: halves, endDate: fmt(end), overlapDays, workdays: wdStr, workdaysLabel: workdaysLabel(wdStr) };
    });

    app.post('/absences', async (req, reply) => {
      const me = req.user!;
      const body = z
        .object({
          type: z.enum(['vacation', 'sick', 'other']).default('vacation'),
          startDate: dateStr,
          endDate: dateStr,
          halfDay: z.boolean().default(false),
          note: z.string().max(500).nullish(),
          userId: uuid.optional(),
        })
        .parse(req.body);
      const uid = body.userId ?? me.id;
      return withUserLock(uid, async () => {
      // Bei „Sonstiges“ ist eine Begründung Pflicht (damit nachvollziehbar ist, warum jemand abwesend ist)
      body.note = body.note?.trim() || null;
      if (body.type === 'other' && (body.note?.length ?? 0) < 3) throw new HttpError(400, 'Für „Sonstiges“ ist eine Begründung erforderlich.', 'reason_required');
      if (uid !== me.id && !isPrivileged(me)) throw new HttpError(403, 'Keine Berechtigung');
      if (yearOf(body.startDate) !== yearOf(body.endDate))
        throw new HttpError(400, 'Anträge dürfen nicht über den Jahreswechsel gehen – bitte in zwei Anträge teilen', 'year_boundary');

      const [target] = await db.select().from(users).where(eq(users.id, uid));
      if (!target) throw new HttpError(404, 'Benutzer nicht gefunden');
      if (target.employmentEnd && body.endDate > target.employmentEnd)
        throw new HttpError(400, `Der Zeitraum liegt nach dem Vertragsende (${target.employmentEnd.split('-').reverse().join('.')})`, 'after_contract_end');
      const days = await countAbsenceDays(db, effectiveState(target.state, await getSettings(db)), body.startDate, body.endDate, body.halfDay, await lookupForType(db, uid, body.type));
      if (days === 0) throw new HttpError(400, 'Der Zeitraum enthält keine Arbeitstage', 'no_workdays');
      // Krankheit darf sich mit geplantem Urlaub überschneiden (der Urlaub wird dann angepasst), nicht mit anderer Krankheit
      await assertNoOverlap(db, uid, body.startDate, body.endDate, undefined, body.type === 'sick' ? ['sick'] : undefined);
      const userState = effectiveState(target.state, await getSettings(db));
      const carved = body.type === 'sick' ? await carveOutAbsences(db, uid, userState, body.startDate, body.endDate) : null;

      // Trägt der Chef für Mitarbeiter ein (z. B. Nachträge für die Vergangenheit), gilt das Kontingent nur als Hinweis, nicht als Sperre
      const byChefForOther = uid !== me.id && isPrivileged(me);
      if (body.type === 'vacation' && !byChefForOther) {
        const bal = await vacationBalance(db, uid, yearOf(body.startDate));
        if (days > bal.remaining)
          throw new HttpError(400, `Nicht genug Resturlaub (${bal.remaining} Tage übrig, ${days} beantragt)`, 'insufficient_vacation');
      }

      // Krankmeldungen und Einträge durch die Leitung brauchen keine Genehmigung
      const auto = body.type === 'sick' || (uid !== me.id && isPrivileged(me));
      const [a] = await db
        .insert(absences)
        .values({
          userId: uid,
          type: body.type,
          startDate: body.startDate,
          endDate: body.endDate,
          halfDay: body.halfDay,
          days,
          note: body.note,
          status: auto ? 'approved' : 'pending',
          decidedBy: auto ? me.id : null,
          decidedAt: auto ? new Date() : null,
        })
        .returning();
      queueAbsenceSync(db, a!.id); // Office-365-Kalender (nur wenn aktiviert; blockiert nicht)
      for (const id of carved?.touched ?? []) queueAbsenceSync(db, id);
      if (a!.status === 'pending') await notifyNewRequest(a!, target.name, req.headers.origin as string | undefined);
      return reply.code(201).send({ ...a, adjusted: carved?.adjustments ?? [] });
      });
    });

    app.post('/absences/:id/decision', { preHandler: requireRole('chef') }, async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const body = z.object({ approve: z.boolean(), note: z.string().max(500).nullish() }).parse(req.body);
      const [a] = await db.select().from(absences).where(eq(absences.id, id));
      if (!a) throw new HttpError(404, 'Antrag nicht gefunden');
      if (a.status !== 'pending') throw new HttpError(409, 'Der Antrag wurde bereits entschieden', 'already_decided');
      const [u] = await db
        .update(absences)
        .set({
          status: body.approve ? 'approved' : 'rejected',
          decidedBy: req.user!.id,
          decidedAt: new Date(),
          decisionNote: body.note,
        })
        .where(eq(absences.id, id))
        .returning();
      queueAbsenceSync(db, id);
      if (u && u.userId !== req.user!.id) {
        const st = await getSettings(db);
        if (st.notifyDecision) {
          const [target] = await db.select({ name: users.name, email: users.email, active: users.active, archived: users.archived }).from(users).where(eq(users.id, u.userId));
          const base = await appBase(db, req.headers.origin as string | undefined);
          if (target?.active && !target.archived && base) queueMail(db, decisionMail({ userName: target.name, type: u.type, startDate: u.startDate, endDate: u.endDate, days: u.days, halfDay: u.halfDay, note: u.note }, body.approve, body.note, `${base}/abwesenheiten`, target.email));
        }
      }
      return u;
    });

    /** Stornierung (offen oder genehmigt): nur der Chef – Mitarbeiter können keine Anträge zurückziehen */
    app.post('/absences/:id/cancel', async (req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const [a] = await db.select().from(absences).where(eq(absences.id, id));
      if (!a) throw new HttpError(404, 'Antrag nicht gefunden');
      const me = req.user!;
      if (!isPrivileged(me)) throw new HttpError(403, 'Anträge kann nur der Chef stornieren', 'cancel_forbidden');
      if (a.status === 'cancelled' || a.status === 'rejected') throw new HttpError(409, 'Bereits storniert oder abgelehnt', 'already_cancelled');
      const [u] = await db.update(absences).set({ status: 'cancelled' }).where(eq(absences.id, id)).returning();
      queueAbsenceSync(db, id);
      return u;
    });
  };
}
