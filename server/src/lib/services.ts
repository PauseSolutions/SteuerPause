import { and, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { absences, companyHolidays, customers, projects, projectUserRates, vacationEntitlements } from '../db/schema.js';
import { HttpError } from './http.js';
import { workingDays } from './holidays.js';

/** Stundensatz-Auflösung: Mitarbeitersatz > Projektsatz > Kundensatz */
export async function resolveRate(db: Db, projectId: string, userId: string) {
  const [p] = await db
    .select({
      active: projects.active,
      billable: projects.billable,
      projectRate: projects.hourlyRateCents,
      customerRate: customers.hourlyRateCents,
      customerActive: customers.active,
    })
    .from(projects)
    .innerJoin(customers, eq(customers.id, projects.customerId))
    .where(eq(projects.id, projectId));
  if (!p) throw new HttpError(404, 'Projekt nicht gefunden');
  const [u] = await db
    .select({ rate: projectUserRates.rateCents })
    .from(projectUserRates)
    .where(and(eq(projectUserRates.projectId, projectId), eq(projectUserRates.userId, userId)));
  return {
    active: p.active && p.customerActive,
    billable: p.billable,
    rateCents: u?.rate ?? p.projectRate ?? p.customerRate,
  };
}

export async function companyOffDays(db: Db, from: string, to: string): Promise<Set<string>> {
  const rows = await db
    .select({ date: companyHolidays.date })
    .from(companyHolidays)
    .where(and(gte(companyHolidays.date, from), lte(companyHolidays.date, to)));
  return new Set(rows.map((r) => r.date));
}

/** Anzahl Abwesenheitstage eines Antrags (Mo–Fr ohne Feiertage des Bundeslandes/Betriebsferien) */
export async function countAbsenceDays(db: Db, state: string, from: string, to: string, halfDay: boolean) {
  if (to < from) throw new HttpError(400, 'Das Ende liegt vor dem Beginn');
  if (halfDay && from !== to) throw new HttpError(400, 'Ein halber Tag ist nur bei eintägigen Anträgen möglich');
  const off = await companyOffDays(db, from, to);
  const days = workingDays(from, to, state, off).length;
  return halfDay ? days * 0.5 : days;
}

export async function assertNoOverlap(db: Db, userId: string, from: string, to: string, ignoreId?: string) {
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
      ),
    );
  if (rows.length) throw new HttpError(409, 'Im gewählten Zeitraum existiert bereits ein Antrag oder eine Abwesenheit');
}

export async function vacationBalance(db: Db, userId: string, year: number) {
  const [ent] = await db
    .select()
    .from(vacationEntitlements)
    .where(and(eq(vacationEntitlements.userId, userId), eq(vacationEntitlements.year, year)));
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
  const entitlement = ent?.days ?? 0;
  const carryover = ent?.carryover ?? 0;
  const taken = sum('approved');
  const pending = sum('pending');
  return {
    year,
    entitlement,
    carryover,
    taken,
    pending,
    remaining: entitlement + carryover - taken - pending,
  };
}

/** Abwesenheitstage (gewichtet) eines Benutzers pro Tag im Zeitraum; für Soll-Stunden */
export async function absenceDayMap(db: Db, userId: string, state: string, from: string, to: string) {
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
  const map = new Map<string, number>();
  for (const a of rows) {
    const s = a.startDate < from ? from : a.startDate;
    const e = a.endDate > to ? to : a.endDate;
    for (const d of workingDays(s, e, state, off)) map.set(d, a.halfDay ? 0.5 : 1);
  }
  return map;
}


