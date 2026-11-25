import { and, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { absences, companyHolidays, users, vacationEntitlements, workSchedules } from '../db/schema.js';
import { effectiveState, getSettings } from './settings.js';
import { HttpError } from './http.js';
import { addDays, fmt, parseDate, workingDays } from './holidays.js';
import { vacationLookup, workdayLookup } from './schedule.js';

export type WorkdayFn = (date: string) => ReadonlySet<number>;

/** Arbeitstage einer Person je Datum (Teilzeit: z. B. nur Di–Fr) nach ihrem Sollzeit-Verlauf */
export async function workdayLookupFor(db: Db, userId: string): Promise<WorkdayFn> {
  return workdayLookup(await db.select().from(workSchedules).where(eq(workSchedules.userId, userId)));
}

/** Wochentage, auf die Urlaub gerechnet wird (kann von den Arbeitstagen abweichen, z. B. 5-Tage-Woche bei 2 Arbeitstagen) */
export async function vacationLookupFor(db: Db, userId: string): Promise<WorkdayFn> {
  return vacationLookup(await db.select().from(workSchedules).where(eq(workSchedules.userId, userId)));
}

/** Urlaub zählt auf die Urlaubs-Wochentage, alles andere (Krank, Sonstiges) auf die Arbeitstage */
export async function lookupForType(db: Db, userId: string, type: string): Promise<WorkdayFn> {
  return type === 'vacation' ? vacationLookupFor(db, userId) : workdayLookupFor(db, userId);
}

/** Ganze betriebliche freie Tage (Brückentage, Betriebsferien) – haben kein Soll */
export async function companyOffDays(db: Db, from: string, to: string): Promise<Set<string>> {
  const rows = await db
    .select({ date: companyHolidays.date })
    .from(companyHolidays)
    .where(and(gte(companyHolidays.date, from), lte(companyHolidays.date, to), eq(companyHolidays.half, false)));
  return new Set(rows.map((r) => r.date));
}

/** Betrieblich HALBE freie Tage (z. B. 24.12./31.12.): Arbeitstag mit nur 50 % Soll, Urlaub zählt dort 0,5 Tage */
export async function companyHalfDays(db: Db, from: string, to: string): Promise<Set<string>> {
  const rows = await db
    .select({ date: companyHolidays.date })
    .from(companyHolidays)
    .where(and(gte(companyHolidays.date, from), lte(companyHolidays.date, to), eq(companyHolidays.half, true)));
  return new Set(rows.map((r) => r.date));
}

/** Summe der Tagesgewichte: normaler Arbeitstag 1, betrieblich halber Tag 0,5 */
export const weighted = (days: string[], half: Set<string>) => days.reduce((s, d) => s + (half.has(d) ? 0.5 : 1), 0);

/** Anzahl Abwesenheitstage eines Antrags (Mo–Fr ohne Feiertage des Bundeslandes/Betriebsferien) */
export async function countAbsenceDays(db: Db, state: string, from: string, to: string, halfDay: boolean, wd?: WorkdayFn) {
  if (to < from) throw new HttpError(400, 'Das Ende liegt vor dem Beginn');
  if (halfDay && from !== to) throw new HttpError(400, 'Ein halber Tag ist nur bei eintägigen Anträgen möglich');
  const off = await companyOffDays(db, from, to);
  const list = workingDays(from, to, state, off, wd);
  if (halfDay) return list.length * 0.5; // ein halber Urlaubstag deckt auch den betrieblich halben Tag ab
  return weighted(list, await companyHalfDays(db, from, to));
}

export async function assertNoOverlap(db: Db, userId: string, from: string, to: string, ignoreId?: string, onlyTypes?: ('vacation' | 'sick' | 'other')[]) {
  const rows = await db
    .select({ id: absences.id })
    .from(absences)
    .where(
      and(
        eq(absences.userId, userId),
        inArray(absences.status, ['pending', 'approved']),
        lte(absences.startDate, to),
        gte(absences.endDate, from),
        ignoreId ? ne(absences.id, ignoreId) : undefined,
        onlyTypes ? inArray(absences.type, onlyTypes) : undefined,
      ),
    );
  if (rows.length) throw new HttpError(409, 'Im gewählten Zeitraum existiert bereits ein Antrag oder eine Abwesenheit', 'absence_overlap');
}

/** Verbrauchte (genehmigt) und beantragte Urlaubstage eines Jahres */
async function vacationUsed(db: Db, userId: string, year: number) {
  const rows = await db
    .select({ days: absences.days, status: absences.status })
    .from(absences)
    .where(
      and(
        eq(absences.userId, userId),
        eq(absences.type, 'vacation'),
        inArray(absences.status, ['pending', 'approved']),
        gte(absences.startDate, `${year}-01-01`),
        lte(absences.startDate, `${year}-12-31`),
      ),
    );
  const sum = (s: string) => rows.filter((r) => r.status === s).reduce((a, r) => a + r.days, 0);
  return { taken: sum('approved'), pending: sum('pending') };
}

/**
 * Urlaubsanspruch eines Jahres. Gibt es keine gespeicherte Zeile, wird er automatisch fortgeschrieben:
 * Anspruch = Anspruch des letzten gepflegten Jahres, Übertrag = Resturlaub des Vorjahres (kettenweise über mehrere Jahre).
 * Wer die Zeile später speichert, überschreibt die Automatik für dieses Jahr.
 */
/** Anteiliger Jahresurlaub im Austrittsjahr: 1/12 je vollem Beschäftigungsmonat, auf halbe Tage aufgerundet */
export function prorateForExit(annualDays: number, end: string): number {
  const [, m, d] = end.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(Number(end.slice(0, 4)), m, 0)).getUTCDate();
  const months = d >= lastDay ? m : m - 1; // Monat zählt voll, wenn das Vertragsende auf den Monatsletzten fällt
  return Math.ceil(((annualDays * months) / 12) * 2) / 2;
}

export async function resolveEntitlement(db: Db, userId: string, year: number): Promise<{ days: number; carryover: number; auto: boolean; proratedFrom?: number } | null> {
  const base = await resolveEntitlementRaw(db, userId, year);
  if (!base) return null;
  const [u] = await db.select({ end: users.employmentEnd }).from(users).where(eq(users.id, userId));
  if (!u?.end) return base;
  const endYear = Number(u.end.slice(0, 4));
  if (year > endYear) return null; // nach dem Vertragsende gibt es keinen Urlaubsanspruch mehr
  if (year === endYear) return { ...base, days: prorateForExit(base.days, u.end), proratedFrom: base.days };
  return base;
}

async function resolveEntitlementRaw(db: Db, userId: string, year: number): Promise<{ days: number; carryover: number; auto: boolean } | null> {
  const all = await db.select().from(vacationEntitlements).where(eq(vacationEntitlements.userId, userId));
  const own = all.find((e) => e.year === year);
  if (own) return { days: own.days, carryover: own.carryover, auto: false };
  const before = all.filter((e) => e.year < year).sort((a, b) => b.year - a.year)[0];
  if (!before) return null;
  let days = before.days;
  let carry = before.carryover;
  for (let y = before.year; y < year; y++) {
    const row = all.find((e) => e.year === y);
    if (row) { days = row.days; carry = row.carryover; }
    const used = await vacationUsed(db, userId, y);
    carry = Math.max(0, days + carry - used.taken - used.pending); // Resturlaub geht ins nächste Jahr
  }
  return { days, carryover: carry, auto: true };
}

export async function vacationBalance(db: Db, userId: string, year: number) {
  const ent = await resolveEntitlement(db, userId, year);
  const { taken, pending } = await vacationUsed(db, userId, year);
  const entitlement = ent?.days ?? 0;
  const carryover = ent?.carryover ?? 0;
  return {
    year,
    entitlement,
    carryover,
    taken,
    pending,
    remaining: entitlement + carryover - taken - pending,
    ...(ent?.proratedFrom != null ? { proratedFrom: ent.proratedFrom } : {}), // Austrittsjahr: anteilig aus diesem Jahresanspruch
  };
}

/**
 * Genehmigte Abwesenheitstage (gewichtet) eines Benutzers pro Tag im Zeitraum; für Soll-Stunden.
 * `work`: Krank/Sonstiges auf den Arbeitstagen; `vac`: Urlaub auf den Urlaubs-Wochentagen (kann abweichen).
 */
export async function absenceDayMaps(db: Db, userId: string, state: string, from: string, to: string) {
  const rows = await db
    .select()
    .from(absences)
    .where(
      and(
        eq(absences.userId, userId),
        eq(absences.status, 'approved'),
        lte(absences.startDate, to),
        gte(absences.endDate, from),
      ),
    );
  const off = await companyOffDays(db, from, to);
  const half = await companyHalfDays(db, from, to);
  const wd = await workdayLookupFor(db, userId);
  const vd = await vacationLookupFor(db, userId);
  const work = new Map<string, number>();
  const vac = new Map<string, number>();
  for (const a of rows) {
    const s = a.startDate < from ? from : a.startDate;
    const e = a.endDate > to ? to : a.endDate;
    const target = a.type === 'vacation' ? vac : work;
    for (const d of workingDays(s, e, state, off, a.type === 'vacation' ? vd : wd)) target.set(d, a.halfDay ? 0.5 : half.has(d) ? 0.5 : 1);
  }
  return { work, vac };
}

/**
 * Rechnet die gespeicherten Tage aller offenen und genehmigten Abwesenheiten neu (nach Änderung von Feiertagen,
 * betrieblichen freien Tagen oder Bundesländern) – damit Resturlaub und Überstundenkonto zusammenpassen.
 */
export async function recalcAbsenceDays(db: Db) {
  const s = await getSettings(db);
  const states = new Map((await db.select({ id: users.id, state: users.state }).from(users)).map((u) => [u.id, effectiveState(u.state, s)]));
  const bySched = new Map<string, (typeof workSchedules.$inferSelect)[]>();
  for (const w of await db.select().from(workSchedules)) bySched.set(w.userId, [...(bySched.get(w.userId) ?? []), w]);
  const lookups = new Map<string, WorkdayFn>();
  const rows = await db.select().from(absences).where(inArray(absences.status, ['pending', 'approved']));
  for (const a of rows) {
    const key = `${a.userId}|${a.type === 'vacation' ? 'v' : 'w'}`; // Urlaub zählt auf die Urlaubs-Wochentage, sonst Arbeitstage
    let wd = lookups.get(key);
    if (!wd) lookups.set(key, (wd = (a.type === 'vacation' ? vacationLookup : workdayLookup)(bySched.get(a.userId) ?? [])));
    const days = await countAbsenceDays(db, states.get(a.userId) ?? s.companyState, a.startDate, a.endDate, a.halfDay, wd).catch(() => a.days);
    if (days !== a.days) await db.update(absences).set({ days }).where(eq(absences.id, a.id));
  }
}

export interface AbsenceAdjustment {
  id: string;
  type: 'vacation' | 'other';
  from: string;
  to: string;
  action: 'cancelled' | 'shortened' | 'split';
  /** gutgeschriebene Arbeitstage */
  freedDays: number;
}

const dayBefore = (d: string) => fmt(addDays(parseDate(d), -1));
const dayAfter = (d: string) => fmt(addDays(parseDate(d), 1));

/** Offene/genehmigte Urlaubs- und sonstige Abwesenheitstage einer Person im Zeitraum (für den Hinweis im Formular) */
export async function overlappingAbsenceDays(db: Db, userId: string, state: string, from: string, to: string) {
  const rows = await db
    .select()
    .from(absences)
    .where(and(eq(absences.userId, userId), inArray(absences.status, ['pending', 'approved']), ne(absences.type, 'sick'), lte(absences.startDate, to), gte(absences.endDate, from)));
  const wdWork = await workdayLookupFor(db, userId);
  const wdVac = await vacationLookupFor(db, userId);
  let days = 0;
  for (const a of rows) {
    const s = a.startDate < from ? from : a.startDate;
    const e = a.endDate > to ? to : a.endDate;
    const off = await companyOffDays(db, s, e);
    const list = workingDays(s, e, state, off, a.type === 'vacation' ? wdVac : wdWork);
    days += a.halfDay ? list.length * 0.5 : weighted(list, await companyHalfDays(db, s, e));
  }
  return days;
}

/**
 * Wer sich krank meldet, während Urlaub (oder eine sonstige Abwesenheit) geplant ist, ist in diesen Tagen krank, nicht im Urlaub:
 * Die Krankheitstage werden aus dem Urlaub herausgenommen und dem Konto gutgeschrieben. Der Urlaub wird dafür
 *  - ganz storniert (wenn er komplett in der Krankheit liegt),
 *  - vorne bzw. hinten gekürzt, oder
 *  - in zwei Teile geteilt (Krankheit mittendrin; der zweite Teil behält Status und Entscheidung).
 */
export async function carveOutAbsences(db: Db, userId: string, state: string, from: string, to: string): Promise<{ adjustments: AbsenceAdjustment[]; touched: string[] }> {
  const rows = await db
    .select()
    .from(absences)
    .where(and(eq(absences.userId, userId), inArray(absences.status, ['pending', 'approved']), ne(absences.type, 'sick'), lte(absences.startDate, to), gte(absences.endDate, from)));
  const wdWork = await workdayLookupFor(db, userId);
  const wdVac = await vacationLookupFor(db, userId);
  const adjustments: AbsenceAdjustment[] = [];
  const touched: string[] = [];
  for (const a of rows) {
    const before = a.startDate < from;
    const after = a.endDate > to;
    const parts: { start: string; end: string }[] = [];
    if (before) parts.push({ start: a.startDate, end: dayBefore(from) });
    if (after) parts.push({ start: dayAfter(to), end: a.endDate });
    // Teile ohne Arbeitstage (nur Wochenende/Feiertage) fallen weg
    const kept: { start: string; end: string; days: number }[] = [];
    for (const pt of parts) {
      const days = await countAbsenceDays(db, state, pt.start, pt.end, false, a.type === 'vacation' ? wdVac : wdWork).catch(() => 0);
      if (days > 0) kept.push({ ...pt, days });
    }
    const freedDays = a.days - kept.reduce((s, k) => s + k.days, 0);
    const [first, second] = kept;
    if (!first) {
      await db.update(absences).set({ status: 'cancelled', decisionNote: 'Durch Krankmeldung ersetzt' }).where(eq(absences.id, a.id));
    } else {
      await db.update(absences).set({ startDate: first.start, endDate: first.end, days: first.days, halfDay: false }).where(eq(absences.id, a.id));
      if (second) {
        const { id: _id, ...copy } = a;
        const [added] = await db.insert(absences).values({ ...copy, startDate: second.start, endDate: second.end, days: second.days, halfDay: false }).returning({ id: absences.id });
        if (added) touched.push(added.id);
      }
    }
    touched.push(a.id);
    adjustments.push({ id: a.id, type: a.type as 'vacation' | 'other', from: a.startDate, to: a.endDate, action: !first ? 'cancelled' : second ? 'split' : 'shortened', freedDays });
  }
  return { adjustments, touched };
}
