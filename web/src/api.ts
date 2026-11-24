export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'content-type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Fehler ${res.status}`);
  return data as T;
}

export type Role = 'chef' | 'ma';
export type Theme = 'system' | 'light' | 'dark';
export interface Me { id: string; name: string; email: string; role: Role; state: string; theme: Theme }
/** state = eigenes Bundesland (null = wie die Firma), effectiveState = das tatsächlich geltende */
export interface User extends Omit<Me, 'state'> { state: string | null; effectiveState: string; employmentStart: string; openingOvertimeHours: number; weeklyHours: number | null; monthlyHours: number | null; workdays: string; workdaysLabel: string; active: boolean }
export interface Entitlement { userId: string; year: number; days: number; carryover: number }
export interface Schedule { userId: string; validFrom: string; weeklyHours: number | null; monthlyHours: number | null; workdays: string }
/** Arbeitstage je Person über die Zeit (nur Wochentage) – für Anzeigen wie „arbeitet nicht“ */
export interface UserWorkdays { userId: string; schedule: { validFrom: string; workdays: string }[] }
export interface Settings { lockedUntil: string | null; pastDaysLimit: number | null; chefBypassLock: boolean; sickNoteAfterDays: number | null; companyName: string; companyState: string; effectiveLockedUntil: string | null }
export interface OvertimeMonth { month: string; workingDays: number; absenceDays: number; targetHours: number; actualHours: number; balanceHours: number; cumulativeHours: number }
export interface Overtime { userName: string; openingHours: number; months: OvertimeMonth[]; balanceHours: number; through: string }
export interface Project { id: string; name: string; active: boolean; entryCount?: number }
export interface Entry {
  id: string; userId: string; userName: string; projectId: string | null; projectName: string | null; deletedProjectName: string | null;
  description: string; startedAt: string; endedAt: string | null; locked?: boolean;
  createdAt: string; createdByName: string | null; updatedAt: string; updatedByName: string | null;
}
export type AbsenceType = 'vacation' | 'sick' | 'other';
export type AbsenceStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export interface Absence {
  id: string; userId: string; userName: string; type: AbsenceType; startDate: string; endDate: string;
  halfDay: boolean; days: number; status: AbsenceStatus; note: string | null; decisionNote: string | null; decidedAt?: string | null; createdAt?: string; sickNote?: SickNote | null;
}
export interface SickNote { required: boolean; confirmed: boolean; confirmedAt: string | null; confirmedByName: string | null; periodStart: string; periodEnd: string; calendarDays: number; afterDays: number | null }
export interface SickTodo { absenceId: string; userId: string; userName: string; start: string; end: string; calendarDays: number; afterDays: number | null }
export interface Balance { year: number; entitlement: number; carryover: number; taken: number; pending: number; remaining: number }
export interface Holiday { date: string; name: string; kind: 'statutory' | 'company'; id?: string }
export interface Group { key: string; label: string; hours: number }

export const hrs = (h: number) => h.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const dateDE = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
export const timeDE = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
export const localISODate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const toLocalInput = (d: Date) => `${localISODate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
/** Sollzeit als Text: „40 Std./Woche“ oder „43,5 Std./Monat“ */
export const hoursLabel = (u: { weeklyHours: number | null; monthlyHours: number | null }) => (u.monthlyHours != null ? `${u.monthlyHours.toLocaleString('de-DE')} Std./Monat` : `${(u.weeklyHours ?? 0).toLocaleString('de-DE')} Std./Woche`);
export const typeLabel: Record<AbsenceType, string> = { vacation: 'Urlaub', sick: 'Krank', other: 'Sonstiges' };
/**
 * Anzeige-Status einer Abwesenheit. Krankmeldungen werden nie „genehmigt“, sondern sind „krank gemeldet“;
 * ab der eingestellten Dauer gilt „AU ausstehend“ (AU = ärztliche Arbeitsunfähigkeitsbescheinigung), bis sie bestätigt wird.
 */
export function absenceBadge(a: Pick<Absence, 'type' | 'status' | 'sickNote'>): { cls: string; label: string } {
  if (a.type === 'sick' && a.status === 'approved') {
    if (a.sickNote?.required) return a.sickNote.confirmed ? { cls: 'approved', label: 'AU bestätigt' } : { cls: 'rejected', label: 'AU ausstehend' };
    return { cls: 'rejected', label: 'Krank gemeldet' };
  }
  return { cls: a.status, label: statusLabel[a.status] };
}
export const statusLabel: Record<AbsenceStatus, string> = { pending: 'Offen', approved: 'Genehmigt', rejected: 'Abgelehnt', cancelled: 'Storniert' };
export const roleLabel: Record<Role, string> = { chef: 'Chef', ma: 'MA' };
export const monthDE = (ym: string) => new Date(ym + '-01T00:00:00').toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
export const signed = (h: number) => `${h > 0 ? '+' : ''}${hrs(h)}`;
export const isPriv = (u: Me) => u.role === 'chef';

/** Stunden eines Eintrags */
export const netHours = (e: Pick<Entry, 'startedAt' | 'endedAt'>) =>
  e.endedAt ? (new Date(e.endedAt).getTime() - new Date(e.startedAt).getTime()) / 3_600_000 : 0;
/** 1,75 → "1:45" */
export const hm = (h: number) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
export const dateTimeDE = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export type IssueCode = 'no_break' | 'break_short' | 'long_stretch' | 'max_hours' | 'rest_short';
export interface ComplianceIssue { userId: string; userName: string; date: string; code: IssueCode; message: string; workHours: number }
export const issueLabel: Record<IssueCode, string> = {
  no_break: 'Pause fehlt',
  break_short: 'Pause zu kurz',
  long_stretch: 'Über 6 h am Stück',
  max_hours: 'Über 10 h am Tag',
  rest_short: 'Ruhezeit unter 11 h',
};
export interface TeamOverviewUser {
  id: string; name: string; role: Role;
  overtime: { balanceHours: number; months: { month: string; balanceHours: number; cumulativeHours: number }[] };
  vacation: { year: number; entitlement: number; carryover: number; taken: number; pending: number; remaining: number };
  sickNotesMissing: number; issueCount: number; issuesByCode: Partial<Record<IssueCode, number>>;
}
export interface TeamOverview { year: number; today: string; users: TeamOverviewUser[] }

/* ---- Teilzeit: Arbeitstage (ISO-Wochentage 1 = Mo … 7 = So, als Ziffernfolge, z. B. '2345' = Di–Fr) ---- */
export const WEEKDAY_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const WEEKDAY_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const DEFAULT_WORKDAYS = '12345';
export const parseWorkdays = (s?: string | null) => { const set = new Set((s ?? '').split('').map(Number).filter((n) => n >= 1 && n <= 7)); return set.size ? set : new Set([1, 2, 3, 4, 5]); };
/** '2345' → „Di–Fr“, '135' → „Mo, Mi, Fr“ */
export function workdaysLabel(s?: string | null): string {
  const d = [...parseWorkdays(s)].sort((a, b) => a - b);
  const contiguous = d.every((x, i) => i === 0 || x === d[i - 1]! + 1);
  return d.length > 2 && contiguous ? `${WEEKDAY_SHORT[d[0]! - 1]}–${WEEKDAY_SHORT[d.at(-1)! - 1]}` : d.map((x) => WEEKDAY_SHORT[x - 1]).join(', ');
}
export const isPartTime = (s?: string | null) => (s ?? DEFAULT_WORKDAYS) !== DEFAULT_WORKDAYS;
/** Arbeitstage einer Person an einem Datum (YYYY-MM-DD) aus ihrem Verlauf */
export function workdaysOn(entry: UserWorkdays | undefined, date: string): Set<number> {
  if (!entry?.schedule.length) return parseWorkdays(DEFAULT_WORKDAYS);
  let hit = entry.schedule[0]!;
  for (const s of entry.schedule) if (s.validFrom <= date) hit = s;
  return parseWorkdays(hit.workdays);
}
export const isoWeekday = (d: Date) => d.getDay() || 7;
