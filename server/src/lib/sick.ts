import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { absences, companyHolidays, users, workSchedules } from '../db/schema.js';
import type { AuthUser } from './auth.js';
import { addDays, fmt, parseDate, workingDays } from './holidays.js';
import { workdayLookup } from './schedule.js';
import { effectiveState, getSettings, type Settings } from './settings.js';

export interface SickPeriod {
  userId: string;
  start: string;
  end: string;
  calendarDays: number;
  ids: string[];
  confirmed: boolean;
  confirmedAt: Date | null;
  confirmedBy: string | null;
}

const diffDays = (a: string, b: string) => Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 86_400_000);

/**
 * Fasst genehmigte Krankmeldungen je Benutzer zu zusammenhängenden Krankheitsphasen zusammen:
 * Meldungen gehören zusammen, wenn sie sich berühren oder dazwischen nur Wochenenden/Feiertage liegen.
 * (Sonst ließe sich die Krankschreibungs-Grenze durch tägliches Einzelmelden umgehen.)
 */
export async function sickPeriods(db: Db, userIds?: string[]): Promise<SickPeriod[]> {
  const rows = await db
    .select()
    .from(absences)
    .where(and(eq(absences.type, 'sick'), eq(absences.status, 'approved'), userIds ? inArray(absences.userId, userIds) : undefined));
  if (rows.length === 0) return [];
  const cs = await getSettings(db);
  const states = new Map((await db.select({ id: users.id, state: users.state }).from(users)).map((u) => [u.id, effectiveState(u.state, cs)]));
  const scheds = new Map<string, (typeof workSchedules.$inferSelect)[]>();
  for (const w of await db.select().from(workSchedules)) scheds.set(w.userId, [...(scheds.get(w.userId) ?? []), w]);
  const company = new Set((await db.select({ d: companyHolidays.date }).from(companyHolidays).where(eq(companyHolidays.half, false))).map((c) => c.d));

  const byUser = new Map<string, typeof rows>();
  for (const r of rows) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r]);

  const out: SickPeriod[] = [];
  for (const [userId, list] of byUser) {
    list.sort((a, b) => a.startDate.localeCompare(b.startDate));
    let cur: SickPeriod | null = null;
    let curRows: typeof rows = [];
    const close = () => {
      if (!cur) return;
      cur.calendarDays = diffDays(cur.start, cur.end) + 1;
      cur.confirmed = curRows.every((r) => r.sickNoteConfirmedAt);
      const latest = curRows.filter((r) => r.sickNoteConfirmedAt).sort((a, b) => b.sickNoteConfirmedAt!.getTime() - a.sickNoteConfirmedAt!.getTime())[0];
      cur.confirmedAt = cur.confirmed ? latest?.sickNoteConfirmedAt ?? null : null;
      cur.confirmedBy = cur.confirmed ? latest?.sickNoteConfirmedBy ?? null : null;
      out.push(cur);
    };
    for (const r of list) {
      if (cur) {
        const gapFrom = fmt(addDays(parseDate(cur.end), 1));
        const gapTo = fmt(addDays(parseDate(r.startDate), -1));
        const touches = r.startDate <= gapFrom || (gapFrom <= gapTo && workingDays(gapFrom, gapTo, states.get(userId) ?? 'NW', company, workdayLookup(scheds.get(userId) ?? [])).length === 0);
        if (touches) {
          cur.end = r.endDate > cur.end ? r.endDate : cur.end;
          cur.ids.push(r.id);
          curRows.push(r);
          continue;
        }
        close();
      }
      cur = { userId, start: r.startDate, end: r.endDate, calendarDays: 0, ids: [r.id], confirmed: false, confirmedAt: null, confirmedBy: null };
      curRows = [r];
    }
    close();
  }
  return out;
}

export const sickNoteRequired = (s: Pick<Settings, 'sickNoteAfterDays'>, p: Pick<SickPeriod, 'calendarDays'>) =>
  s.sickNoteAfterDays !== null && s.sickNoteAfterDays !== undefined && p.calendarDays > s.sickNoteAfterDays;

/**
 * Ergänzt Abwesenheiten um den Krankschreibungs-Status.
 * Sichtbar nur für den Chef und die betroffene Person selbst.
 */
export async function withSickInfo<T extends { id: string; userId: string; type: string; status: string }>(db: Db, rows: T[], settings: Settings, viewer: AuthUser) {
  const sickUsers = [...new Set(rows.filter((r) => r.type === 'sick').map((r) => r.userId))];
  const periods = sickUsers.length ? await sickPeriods(db, sickUsers) : [];
  const byAbsence = new Map<string, SickPeriod>();
  for (const p of periods) for (const id of p.ids) byAbsence.set(id, p);
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));

  return rows.map((r) => {
    const p = byAbsence.get(r.id);
    const visible = viewer.role === 'chef' || viewer.id === r.userId;
    if (!p || !visible) return { ...r, sickNote: null };
    const required = sickNoteRequired(settings, p);
    return {
      ...r,
      sickNote: {
        required,
        confirmed: p.confirmed,
        confirmedAt: p.confirmedAt,
        confirmedByName: p.confirmedBy ? names.get(p.confirmedBy) ?? null : null,
        periodStart: p.start,
        periodEnd: p.end,
        calendarDays: p.calendarDays,
        afterDays: settings.sickNoteAfterDays,
      },
    };
  });
}
