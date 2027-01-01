import { and, eq, gte, inArray, isNotNull, lt } from 'drizzle-orm';
import { config } from '../config.js';
import type { Db } from '../db/index.js';
import { timeEntries, users } from '../db/schema.js';
import { localDate, startOfLocalDay } from './dates.js';
import { addDays, fmt, parseDate } from './holidays.js';

/**
 * Prüfung der Zeiten nach dem Arbeitszeitgesetz (ArbZG):
 *  - § 4: Ruhepause – mehr als 6 h Arbeit: mind. 30 min, mehr als 9 h: mind. 45 min.
 *         Pausen zählen erst ab 15 min am Stück; nach spätestens 6 h muss eine Pause liegen.
 *  - § 3: höchstens 10 h Arbeit pro Tag
 *  - § 5: mind. 11 h Ruhezeit zwischen zwei Arbeitstagen
 * Die Pause ergibt sich aus den Lücken zwischen den Zeiteinträgen eines Tages.
 */
export type IssueCode = 'no_break' | 'break_short' | 'long_stretch' | 'max_hours' | 'rest_short';

export interface Issue {
  userId: string;
  userName: string;
  date: string; // YYYY-MM-DD
  code: IssueCode;
  message: string;
  /** Arbeitszeit des Tages in Stunden (zur Anzeige) */
  workHours: number;
}

export const MIN_BREAK_BLOCK_MIN = 15;
export const STRETCH_LIMIT_MIN = 6 * 60;
const MAX_DAY_MIN = 10 * 60;
const REST_MIN = 11 * 60;

export interface Span { start: Date; end: Date }

const mins = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 60_000);
export const requiredBreakMin = (workMin: number) => (workMin > 9 * 60 ? 45 : workMin > 6 * 60 ? 30 : 0);
const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`;

/** Kennzahlen eines Tages aus seinen Einträgen */
export function analyzeDay(spans: Span[]) {
  const s = [...spans].sort((a, b) => a.start.getTime() - b.start.getTime());
  let workMin = 0;
  let breakMin = 0; // nur Pausen ab 15 min am Stück
  let longest = 0;
  let stretch = 0;
  s.forEach((sp, i) => {
    const d = mins(sp.start, sp.end);
    workMin += d;
    const prev = s[i - 1];
    const gap = prev ? mins(prev.end, sp.start) : 0;
    if (prev && gap >= MIN_BREAK_BLOCK_MIN) {
      breakMin += gap;
      stretch = 0;
    }
    stretch += d + (prev && gap > 0 && gap < MIN_BREAK_BLOCK_MIN ? gap : 0);
    longest = Math.max(longest, stretch);
  });
  return { workMin, breakMin, longestStretchMin: longest, first: s[0]?.start, last: s.at(-1)?.end };
}

/** Verstöße eines einzelnen Tages (ohne Ruhezeit zwischen den Tagen) */
export function dayIssues(spans: Span[]): { code: IssueCode; message: string }[] {
  if (spans.length === 0) return [];
  const a = analyzeDay(spans);
  const out: { code: IssueCode; message: string }[] = [];
  const need = requiredBreakMin(a.workMin);
  if (need > 0 && a.breakMin === 0)
    out.push({ code: 'no_break', message: `Keine Pause eingetragen (bei ${hm(a.workMin)} Arbeitszeit sind mindestens ${need} Minuten Pflicht)` });
  else if (a.breakMin < need)
    out.push({ code: 'break_short', message: `Pause zu kurz: ${a.breakMin} statt mindestens ${need} Minuten bei ${hm(a.workMin)} Arbeitszeit` });
  if (a.longestStretchMin > STRETCH_LIMIT_MIN && a.breakMin > 0)
    out.push({ code: 'long_stretch', message: `Mehr als 6 Stunden am Stück gearbeitet (${hm(a.longestStretchMin)} ohne Pause von mind. 15 Minuten)` });
  if (a.workMin > MAX_DAY_MIN) out.push({ code: 'max_hours', message: `Mehr als 10 Stunden Arbeitszeit an einem Tag (${hm(a.workMin)})` });
  return out;
}

/**
 * Wird beim Speichern und Verschieben geprüft: Nicht zulässig sind ein Block über 6 Stunden ohne Pause
 * und eine zu kurze Gesamtpause (über 6 h: 30 min, über 9 h: 45 min; Pausen zählen ab 15 min am Stück).
 */
export function blockingMessage(spans: Span[]): string | null {
  const a = analyzeDay(spans);
  if (a.longestStretchMin > STRETCH_LIMIT_MIN)
    return `Mehr als 6 Stunden am Stück ohne Pause (${hm(a.longestStretchMin)}) ist nicht zulässig. Bitte eine Pause eintragen – gesetzlich mindestens 30 Minuten (ab 9 Stunden Arbeitszeit 45 Minuten).`;
  const need = requiredBreakMin(a.workMin);
  if (a.breakMin < need)
    return `So geht das nicht: Bei ${hm(a.workMin)} Arbeitszeit an diesem Tag sind mindestens ${need} Minuten Pause Pflicht (vorhanden: ${a.breakMin} Min.; Pausen zählen ab 15 Minuten am Stück). Bitte die Pause verlängern oder die Zeit anders legen.`;
  return null;
}

/**
 * Prüft alle Zeiten der Personen im Zeitraum [from, to] (lokale Daten, inklusive).
 * Für die Ruhezeit wird der Tag vor `from` mitgelesen.
 */
export async function findIssues(db: Db, from: string, to: string, userIds?: string[]): Promise<Issue[]> {
  const tz = config.timezone;
  const lo = startOfLocalDay(fmt(addDays(parseDate(from), -1)), tz);
  const hi = startOfLocalDay(fmt(addDays(parseDate(to), 1)), tz);
  const rows = await db
    .select({ userId: timeEntries.userId, startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt })
    .from(timeEntries)
    .where(
      and(
        isNotNull(timeEntries.endedAt),
        gte(timeEntries.startedAt, lo),
        lt(timeEntries.startedAt, hi),
        userIds ? inArray(timeEntries.userId, userIds) : undefined,
      ),
    );
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));

  const perUser = new Map<string, Map<string, Span[]>>();
  for (const r of rows) {
    const days = perUser.get(r.userId) ?? new Map<string, Span[]>();
    const k = localDate(r.startedAt, tz);
    days.set(k, [...(days.get(k) ?? []), { start: r.startedAt, end: r.endedAt! }]);
    perUser.set(r.userId, days);
  }

  const out: Issue[] = [];
  for (const [userId, days] of perUser) {
    const keys = [...days.keys()].sort();
    let prevEnd: Date | undefined;
    for (const date of keys) {
      const spans = days.get(date)!;
      const a = analyzeDay(spans);
      const inRange = date >= from && date <= to;
      if (inRange) {
        for (const i of dayIssues(spans)) out.push({ userId, userName: names.get(userId) ?? '', date, code: i.code, message: i.message, workHours: Math.round((a.workMin / 60) * 100) / 100 });
        if (prevEnd && a.first && mins(prevEnd, a.first) < REST_MIN)
          out.push({ userId, userName: names.get(userId) ?? '', date, code: 'rest_short', message: `Ruhezeit zu kurz: nur ${hm(mins(prevEnd, a.first))} seit dem letzten Arbeitsende (mindestens 11 Stunden)`, workHours: Math.round((a.workMin / 60) * 100) / 100 });
      }
      prevEnd = a.last;
    }
  }
  return out.sort((x, y) => y.date.localeCompare(x.date) || x.userName.localeCompare(y.userName));
}

/** Alle Zeiten eines Benutzers an den Tagen der neuen Teile (für die Prüfung beim Speichern) */
export async function spansOnDays(db: Db, userId: string, parts: Span[], ignoreId?: string | string[]): Promise<Span[]> {
  const ignore = ignoreId === undefined ? [] : Array.isArray(ignoreId) ? ignoreId : [ignoreId];
  const tz = config.timezone;
  const days = [...new Set(parts.map((p) => localDate(p.start, tz)))];
  const out: Span[] = [...parts];
  for (const d of days) {
    const rows = await db
      .select({ id: timeEntries.id, startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt })
      .from(timeEntries)
      .where(and(eq(timeEntries.userId, userId), isNotNull(timeEntries.endedAt), gte(timeEntries.startedAt, startOfLocalDay(d, tz)), lt(timeEntries.startedAt, startOfLocalDay(fmt(addDays(parseDate(d), 1)), tz))));
    for (const r of rows) if (!ignore.includes(r.id)) out.push({ start: r.startedAt, end: r.endedAt! });
  }
  return out;
}
