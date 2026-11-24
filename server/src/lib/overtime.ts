import { and, eq, gte, isNotNull, lt } from 'drizzle-orm';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { timeEntries, users, workSchedules } from '../db/schema.js';
import { hoursBetween, localDate, startOfLocalDay } from './dates.js';
import { addDays, fmt, parseDate, workingDays } from './holidays.js';
import { HttpError } from './http.js';
import { weeklyHoursOn } from './schedule.js';
import { absenceDayMap, companyOffDays } from './services.js';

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
 * Soll je Arbeitstag = Wochenstunden (laut Sollzeit-Verlauf) / 5; Feiertage des Bundeslandes,
 * betriebliche freie Tage und Wochenenden zählen nicht; genehmigte Abwesenheit reduziert das Soll.
 */
export async function computeOvertime(db: Db, userId: string, through: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
  const schedules = await db.select().from(workSchedules).where(eq(workSchedules.userId, userId));
  const start = u.employmentStart;
  const empty = { userId: u.id, userName: u.name, openingHours: u.openingOvertimeHours, through, months: [] as OvertimeMonth[], balanceHours: u.openingOvertimeHours };
  if (start > through) return empty;

  const off = await companyOffDays(db, start, through);
  const workdays = workingDays(start, through, u.state, off);
  const absent = await absenceDayMap(db, u.id, u.state, start, through);

  const entries = await db
    .select({ startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt, breakMinutes: timeEntries.breakMinutes })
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
  for (let d = parseDate(start.slice(0, 7) + '-01'); fmt(d) <= through; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) get(fmt(d).slice(0, 7));

  for (const day of workdays) {
    const m = get(day.slice(0, 7));
    const abs = absent.get(day) ?? 0;
    m.workingDays += 1;
    m.absenceDays += abs;
    m.targetHours += (weeklyHoursOn(schedules, day) / 5) * (1 - abs);
  }
  for (const e of entries) get(localDate(e.startedAt, config.timezone).slice(0, 7)).actualHours += hoursBetween(e.startedAt, e.endedAt!) - e.breakMinutes / 60;

  let running = u.openingOvertimeHours;
  const list = [...months.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => {
      const balance = m.actualHours - m.targetHours;
      running += balance;
      return { ...m, targetHours: round2(m.targetHours), actualHours: round2(m.actualHours), balanceHours: round2(balance), cumulativeHours: round2(running) };
    });
  return { ...empty, months: list, balanceHours: round2(running) };
}
