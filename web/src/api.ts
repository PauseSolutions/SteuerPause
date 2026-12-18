// Die API-Typen stammen aus dem gemeinsamen Paket (@pause-zeit/shared) – dieselben Schemas prüfen im Server die echten Antworten
import type { Absence, AbsenceStatus, AbsenceType, Entry, IssueCode, Me, Role, UserWorkdays } from '@pause-zeit/shared';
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

export type { Absence, AbsenceStatus, AbsenceType, Balance, ComplianceIssue, Entitlement, Entry, Group, Holiday, IssueCode, Me, Overtime, OvertimeMonth, Client, DayTemplate, Service, RecentTarget, Role, Schedule, Settings, SickNote, SickTodo, TeamOverview, TeamOverviewUser, Theme, User, UserWorkdays } from '@pause-zeit/shared';

export const hrs = (h: number) => h.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const dateDE = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
export const timeDE = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
export const localISODate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const toLocalInput = (d: Date) => `${localISODate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
/** Sollzeit als Text: „40 Std./Woche“ oder „43,5 Std./Monat“ */
export const hoursLabel = (u: { weeklyHours: number | null; monthlyHours: number | null; workdays?: string }) => (u.workdays === '' ? 'keine Sollzeit' : u.monthlyHours != null ? `${u.monthlyHours.toLocaleString('de-DE')} Std./Monat` : `${(u.weeklyHours ?? 0).toLocaleString('de-DE')} Std./Woche`);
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

export const issueLabel: Record<IssueCode, string> = {
  no_break: 'Pause fehlt',
  break_short: 'Pause zu kurz',
  long_stretch: 'Über 6 h am Stück',
  max_hours: 'Über 10 h am Tag',
  rest_short: 'Ruhezeit unter 11 h',
};

/* ---- Teilzeit: Arbeitstage (ISO-Wochentage 1 = Mo … 7 = So, als Ziffernfolge, z. B. '2345' = Di–Fr) ---- */
export const WEEKDAY_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const WEEKDAY_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const DEFAULT_WORKDAYS = '12345';
/** nicht gesetzt = Mo–Fr; leerer Text '' = arbeitet nie (keine Arbeitstage, z. B. Freelancer) */
export const parseWorkdays = (s?: string | null) => (s == null ? new Set([1, 2, 3, 4, 5]) : new Set(s.split('').map(Number).filter((n) => n >= 1 && n <= 7)));
export const hasNoSchedule = (u: { workdays?: string | null }) => u.workdays === '';
/** '2345' → „Di–Fr“, '135' → „Mo, Mi, Fr“ */
export function workdaysLabel(s?: string | null): string {
  const d = [...parseWorkdays(s)].sort((a, b) => a - b);
  if (d.length === 0) return 'keine';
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
/** Wochentage, auf die bei einer Person an einem Datum Urlaub gerechnet wird (Standard: die Arbeitstage) */
export function vacationWeekdaysOn(entry: UserWorkdays | undefined, date: string): Set<number> {
  if (!entry?.schedule.length) return parseWorkdays(DEFAULT_WORKDAYS);
  let hit = entry.schedule[0]!;
  for (const s of entry.schedule) if (s.validFrom <= date) hit = s;
  return parseWorkdays(hit.vacationWeekdays ?? hit.workdays);
}
export const isoWeekday = (d: Date) => d.getDay() || 7;
