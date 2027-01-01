/**
 * Gemeinsame API-Typen als Zod-Schemas.
 *  - Die Oberfläche importiert daraus nur **Typen** (kein Laufzeit-Code im Browser-Paket).
 *  - Die Server-Tests prüfen echte API-Antworten gegen diese Schemas – weicht der Server ab, schlägt ein Test fehl.
 * Zeitpunkte sind ISO-8601-Strings (UTC), Kalendertage `YYYY-MM-DD`.
 */
import { z } from 'zod';

export const roleSchema = z.enum(['chef', 'ma']);
export const themeSchema = z.enum(['system', 'light', 'dark']);
export const absenceTypeSchema = z.enum(['vacation', 'sick', 'other']);
export const absenceStatusSchema = z.enum(['pending', 'approved', 'rejected', 'cancelled']);
export const issueCodeSchema = z.enum(['no_break', 'break_short', 'long_stretch', 'max_hours', 'rest_short']);

/** Antwort jeder Fehlerantwort */
export const apiErrorSchema = z.object({ error: z.string(), code: z.string() });

export const dayTemplateSchema = z.object({ start: z.string(), end: z.string(), breakAt: z.string(), breakMin: z.number() });
export const meSchema = z.object({ mustChangePassword: z.boolean().optional(), dayTemplates: z.record(z.string(), dayTemplateSchema).nullable().optional(),  id: z.string(), name: z.string(), email: z.string(), role: roleSchema, state: z.string(), theme: themeSchema, timeBinding: z.boolean().optional(), permissions: z.array(z.string()).optional() });

/** state = eigenes Bundesland (null = wie die Firma), effectiveState = das tatsächlich geltende */
export const userSchema = z.object({
  id: z.string(), name: z.string(), email: z.string(), role: roleSchema, theme: themeSchema.optional(),
  state: z.string().nullable(), effectiveState: z.string(), employmentStart: z.string(), employmentEnd: z.string().nullable().optional(), openingOvertimeHours: z.number(), timeBinding: z.boolean(),
  weeklyHours: z.number().nullable(), monthlyHours: z.number().nullable(), workdays: z.string(), workdaysLabel: z.string(), vacationWeekdays: z.string().nullable().optional(), vacationWeekdaysLabel: z.string().nullable().optional(), active: z.boolean(), archived: z.boolean().optional(),
});

export const entitlementSchema = z.object({ userId: z.string(), year: z.number(), days: z.number(), carryover: z.number(), auto: z.boolean().optional(), proratedDays: z.number().optional() });
export const scheduleSchema = z.object({ userId: z.string(), validFrom: z.string(), weeklyHours: z.number().nullable(), monthlyHours: z.number().nullable(), workdays: z.string(), vacationWeekdays: z.string().nullable().optional() });
/** Arbeitstage je Person über die Zeit (nur Wochentage) */
export const userWorkdaysSchema = z.object({ userId: z.string(), schedule: z.array(z.object({ validFrom: z.string(), workdays: z.string(), vacationWeekdays: z.string().nullable().optional() })) });

export const settingsSchema = z.object({
  lockedUntil: z.string().nullable(), overtimeStart: z.string().nullable(), pastDaysLimit: z.number().nullable(), futureDaysLimit: z.number().nullable(), chefBypassLock: z.boolean(), sickNoteAfterDays: z.number().nullable(),
  companyName: z.string(), companyState: z.string(), defaultDay: dayTemplateSchema.optional(), effectiveLockedUntil: z.string().nullable(), effectiveFutureUntil: z.string().nullable(),
});

export const overtimeMonthSchema = z.object({ month: z.string(), workingDays: z.number(), absenceDays: z.number(), targetHours: z.number(), actualHours: z.number(), balanceHours: z.number(), cumulativeHours: z.number() });
export const overtimeSchema = z.object({ userName: z.string(), timeBinding: z.boolean(), openingHours: z.number(), months: z.array(overtimeMonthSchema), balanceHours: z.number(), through: z.string() });

export const clientSchema = z.object({ id: z.string(), kind: z.enum(['internal', 'client']), number: z.string().nullable(), name: z.string(), active: z.boolean(), source: z.string().optional(), ownerId: z.string().nullable().optional(), ownerName: z.string().nullable().optional(), street: z.string().optional(), zip: z.string().optional(), city: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), mine: z.boolean().optional(), serviceCount: z.number().optional() });
export const serviceSchema = z.object({ id: z.string(), name: z.string(), sort: z.number(), active: z.boolean(), extra: z.boolean().optional(), entryCount: z.number().optional() });
export const recentTargetSchema = z.object({ clientId: z.string(), serviceId: z.string(), clientName: z.string(), clientNumber: z.string().nullable(), kind: z.string(), serviceName: z.string(), reason: z.enum(['recent', 'own']).optional() });

export const entrySchema = z.object({
  id: z.string(), userId: z.string(), userName: z.string(), clientId: z.string().nullable(), clientName: z.string().nullable(), clientNumber: z.string().nullable(), clientKind: z.string().nullable(), serviceId: z.string().nullable(), serviceName: z.string().nullable(),
  description: z.string(), externalId: z.string().nullable().optional(), blockId: z.string().nullable().optional(), serviceExtra: z.boolean().nullable().optional(), aboutUserId: z.string().nullable().optional(), startedAt: z.string(), endedAt: z.string().nullable(), locked: z.boolean().optional(),
  createdAt: z.string(), createdByName: z.string().nullable(), updatedAt: z.string(), updatedByName: z.string().nullable(),
});

export const sickNoteSchema = z.object({
  required: z.boolean(), confirmed: z.boolean(), confirmedAt: z.string().nullable(), confirmedByName: z.string().nullable(),
  periodStart: z.string(), periodEnd: z.string(), calendarDays: z.number(), afterDays: z.number().nullable(),
});
export const absenceSchema = z.object({
  id: z.string(), userId: z.string(), userName: z.string(), type: absenceTypeSchema, startDate: z.string(), endDate: z.string(),
  halfDay: z.boolean(), days: z.number(), status: absenceStatusSchema, note: z.string().nullable(), decisionNote: z.string().nullable(),
  decidedAt: z.string().nullable().optional(), createdAt: z.string().optional(), sickNote: sickNoteSchema.nullable().optional(),
});
export const sickTodoSchema = z.object({ absenceId: z.string(), userId: z.string(), userName: z.string(), start: z.string(), end: z.string(), calendarDays: z.number(), afterDays: z.number().nullable() });
export const balanceSchema = z.object({ year: z.number(), entitlement: z.number(), carryover: z.number(), taken: z.number(), pending: z.number(), remaining: z.number(), proratedFrom: z.number().optional() });
export const holidaySchema = z.object({ date: z.string(), name: z.string(), kind: z.enum(['statutory', 'company']), id: z.string().optional(), half: z.boolean().optional() });
export const groupSchema = z.object({ key: z.string(), label: z.string(), hours: z.number() });
export const stateInfoSchema = z.object({ code: z.string(), name: z.string() });

export const complianceIssueSchema = z.object({ userId: z.string(), userName: z.string(), date: z.string(), code: issueCodeSchema, message: z.string(), workHours: z.number() });
export const teamOverviewUserSchema = z.object({
  id: z.string(), name: z.string(), role: roleSchema, employmentEnd: z.string().nullable().optional(), timeBinding: z.boolean(), monthHours: z.number(),
  overtime: z.object({ balanceHours: z.number(), months: z.array(z.object({ month: z.string(), balanceHours: z.number(), cumulativeHours: z.number() })) }),
  vacation: balanceSchema, sickNotesMissing: z.number(), issueCount: z.number(), issuesByCode: z.record(z.string(), z.number()),
});
export const teamOverviewSchema = z.object({ year: z.number(), today: z.string(), users: z.array(teamOverviewUserSchema) });

export const absencePreviewSchema = z.object({
  days: z.number(), calendarDays: z.number(), overlapDays: z.number(), endDate: z.string(), workdays: z.string(), workdaysLabel: z.string(),
  halfDays: z.array(z.object({ date: z.string(), name: z.string() })).optional(), holidays: z.array(z.object({ date: z.string(), name: z.string() })),
});
export const sessionInfoSchema = z.object({ id: z.string(), kind: z.enum(['web', 'app']), label: z.string().nullable(), createdAt: z.string(), expiresAt: z.string(), current: z.boolean() });

export type Role = z.infer<typeof roleSchema>;
export type DayTemplate = z.infer<typeof dayTemplateSchema>;
export type Theme = z.infer<typeof themeSchema>;
export type AbsenceType = z.infer<typeof absenceTypeSchema>;
export type AbsenceStatus = z.infer<typeof absenceStatusSchema>;
export type IssueCode = z.infer<typeof issueCodeSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
export type Me = z.infer<typeof meSchema>;
export type User = z.infer<typeof userSchema>;
export type Entitlement = z.infer<typeof entitlementSchema>;
export type Schedule = z.infer<typeof scheduleSchema>;
export type UserWorkdays = z.infer<typeof userWorkdaysSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export type OvertimeMonth = z.infer<typeof overtimeMonthSchema>;
export type Overtime = z.infer<typeof overtimeSchema>;
export type Client = z.infer<typeof clientSchema>;
export type Service = z.infer<typeof serviceSchema>;
export type RecentTarget = z.infer<typeof recentTargetSchema>;
export type Entry = z.infer<typeof entrySchema>;
export type SickNote = z.infer<typeof sickNoteSchema>;
export type Absence = z.infer<typeof absenceSchema>;
export type SickTodo = z.infer<typeof sickTodoSchema>;
export type Balance = z.infer<typeof balanceSchema>;
export type Holiday = z.infer<typeof holidaySchema>;
export type Group = z.infer<typeof groupSchema>;
export type StateInfo = z.infer<typeof stateInfoSchema>;
export type ComplianceIssue = z.infer<typeof complianceIssueSchema>;
export type TeamOverviewUser = z.infer<typeof teamOverviewUserSchema>;
export type TeamOverview = z.infer<typeof teamOverviewSchema>;
export type AbsencePreview = z.infer<typeof absencePreviewSchema>;
export type SessionInfo = z.infer<typeof sessionInfoSchema>;
