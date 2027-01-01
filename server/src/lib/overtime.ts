import { and, eq, gte, isNotNull, lt } from 'drizzle-orm';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { timeEntries, users, workSchedules } from '../db/schema.js';
import { hoursBetween, localDate, startOfLocalDay } from './dates.js';
import { addDays, fmt, parseDate, workingDays } from './holidays.js';
import { vacationLookup, workdayLookup } from './schedule.js';
import { effectiveState, getSettings } from './settings.js';
import { HttpError } from './http.js';
import { scheduleOn } from './schedule.js';
import { absenceDayMaps, companyHalfDays, companyOffDays } from './services.js';

export const round2 = (n: number) => Math.round(n * 100) / 100;

export interface OvertimeMonth {
  month: string; // YYYY-MM
  workingDays: number;
  absenceDays: number;
  targetHours: number;
  actualHours: number;
  balanceHours: number;
  /** Kontostand inkl. Anfangssaldo am Ende dieses Monats */
  cumulativeHours: number;
}

/**
 * Überstundenkonto ab Eintrittsdatum bis `through` (inklusive).
 * Soll je Arbeitstag laut Sollzeit-Verlauf:
 *  - Wochenstunden: Wochenstunden / Anzahl der Arbeitstage pro Woche (Standard 5; bei Teilzeit z. B. 4 für Di–Fr)
 *  - Monatskontingent: Monatsstunden / Arbeitstage des ganzen Monats (so wird der Eintrittsmonat anteilig gerechnet,
 *    der laufende Monat nur bis heute, und Abwesenheit mindert das Soll anteilig)
 * Feiertage des Bundeslandes, betriebliche freie Tage und alle Tage, an denen die Person laut Sollzeit nicht arbeitet, haben kein Soll;
 * wer trotzdem an einem solchen Tag arbeitet, sammelt dafür Plusstunden.
 */
export async function computeOvertime(db: Db, userId: string, throughRequested: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
  const through = u.employmentEnd && u.employmentEnd < throughRequested ? u.employmentEnd : throughRequested; // nach Vertragsende: kein Soll mehr, Konto bleibt stehen
  const schedules = await db.select().from(workSchedules).where(eq(workSchedules.userId, userId));
  const st = await getSettings(db);
  const start = st.overtimeStart && st.overtimeStart > u.employmentStart ? st.overtimeStart : u.employmentStart; // Einführung des Portals: davor kein Soll
  const empty = { userId: u.id, userName: u.name, timeBinding: u.timeBinding, openingHours: u.openingOvertimeHours, through, months: [] as OvertimeMonth[], balanceHours: u.openingOvertimeHours };
  if (start > through) return empty;

  const [ty, tm] = through.split('-').map(Number) as [number, number];
  const throughMonthEnd = fmt(new Date(Date.UTC(ty, tm, 0)));
  const off = await companyOffDays(db, start, throughMonthEnd); // bis Monatsende: für die Arbeitstage ganzer Monate
  const halfDays = await companyHalfDays(db, start, throughMonthEnd); // betrieblich halbe Tage: nur 50 % Soll
  const state = effectiveState(u.state, st);
  const wd = workdayLookup(schedules); // Teilzeit: nur die eigenen Arbeitstage haben Soll
  const workdays = workingDays(start, through, state, off, wd);
  const vd = vacationLookup(schedules); // Urlaub kann auf andere Wochentage gerechnet werden als gearbeitet wird
  const { work: absent, vac: absentVac } = await absenceDayMaps(db, u.id, state, start, through);

  const entries = await db
    .select({ startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt })
    .from(timeEntries)
    .where(
      and(
        eq(timeEntries.userId, u.id),
        isNotNull(timeEntries.endedAt),
        gte(timeEntries.startedAt, startOfLocalDay(start, config.timezone)),
        lt(timeEntries.startedAt, startOfLocalDay(fmt(addDays(parseDate(through), 1)), config.timezone)),
      ),
    );

  const months = new Map<string, OvertimeMonth>();
  const get = (key: string) => {
    let m = months.get(key);
    if (!m) months.set(key, (m = { month: key, workingDays: 0, absenceDays: 0, targetHours: 0, actualHours: 0, balanceHours: 0, cumulativeHours: 0 }));
    return m;
  };
  // alle Monate zwischen Eintritt und through anlegen (auch ohne Daten)
  const monthWorkdays = new Map<string, number>(); // Arbeitstage des GANZEN Monats (Bezug für Monatskontingente)
  const monthVacDays = new Map<string, number>(); // Urlaubs-Wochentage des ganzen Monats (Bezug für den Urlaubsabzug bei Monatskontingent)
  for (let d = parseDate(start.slice(0, 7) + '-01'); fmt(d) <= through; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    const key = fmt(d).slice(0, 7);
    get(key);
    const monthEnd = fmt(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
    monthWorkdays.set(key, workingDays(fmt(d), monthEnd, state, off, wd).length);
    monthVacDays.set(key, workingDays(fmt(d), monthEnd, state, off, vd).length);
  }

  for (const day of workdays) {
    const m = get(day.slice(0, 7));
    const abs = absent.get(day) ?? 0;
    m.workingDays += 1;
    m.absenceDays += abs;
    const sch = scheduleOn(schedules, day);
    const perDay = sch?.monthlyHours != null ? sch.monthlyHours / (monthWorkdays.get(day.slice(0, 7)) || 1) : (sch?.weeklyHours ?? 0) / Math.max(1, wd(day).size);
    m.targetHours += perDay * Math.max(0, (halfDays.has(day) ? 0.5 : 1) - abs);
  }
  // Urlaub: jeder Urlaubstag mindert das Soll um den Tageswert der Urlaubswoche (Wochenzeit ÷ Anzahl der Urlaubs-Wochentage;
  // bei Monatskontingent Monatsstunden ÷ Urlaubs-Wochentage des Monats) – auch wenn er auf einen Tag fällt, an dem sonst nicht gearbeitet wird
  for (const [day, w] of absentVac) {
    const m = get(day.slice(0, 7));
    const sch = scheduleOn(schedules, day);
    const credit = sch?.monthlyHours != null ? sch.monthlyHours / (monthVacDays.get(day.slice(0, 7)) || 1) : (sch?.weeklyHours ?? 0) / Math.max(1, vd(day).size);
    m.targetHours -= credit * w;
    m.absenceDays += w;
  }
  for (const e of entries) {
    const day = localDate(e.startedAt, config.timezone);
    if (wd(day).size === 0) continue; // „arbeitet nie“ (z. B. Freelancer): kein Überstundenkonto, erfasste Zeit erzeugt keine Plusstunden
    get(day.slice(0, 7)).actualHours += hoursBetween(e.startedAt, e.endedAt!);
  }

  let running = u.openingOvertimeHours;
  const list = [...months.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => {
      m.targetHours = Math.max(0, m.targetHours);
      const balance = m.actualHours - m.targetHours;
      running += balance;
      return { ...m, targetHours: round2(m.targetHours), actualHours: round2(m.actualHours), balanceHours: round2(balance), cumulativeHours: round2(running) };
    });
  return { ...empty, months: list, balanceHours: round2(running) };
}
