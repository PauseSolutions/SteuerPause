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

export type Role = 'admin' | 'manager' | 'employee';
export interface Me { id: string; name: string; email: string; role: Role; state: string; weeklyHours: number }
export interface User extends Me { employmentStart: string | null; active: boolean }
export interface Customer { id: string; name: string; number: string | null; hourlyRateCents: number; note: string | null; active: boolean }
export interface Project { id: string; name: string; customerId: string; customerName: string; hourlyRateCents?: number | null; customerRateCents?: number; billable: boolean; active: boolean }
export interface Entry {
  id: string; userId: string; userName: string; projectId: string; projectName: string; customerName: string;
  description: string; startedAt: string; endedAt: string | null; billable: boolean; rateCents: number;
}
export type AbsenceType = 'vacation' | 'sick' | 'other';
export type AbsenceStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export interface Absence {
  id: string; userId: string; userName: string; type: AbsenceType; startDate: string; endDate: string;
  halfDay: boolean; days: number; status: AbsenceStatus; note: string | null; decisionNote: string | null;
}
export interface Balance { year: number; entitlement: number; carryover: number; taken: number; pending: number; remaining: number }
export interface Holiday { date: string; name: string; kind: 'statutory' | 'company'; id?: string }
export interface Group { key: string; label: string; sub?: string; hours: number; billableHours: number; revenueCents: number }

export const eur = (cents: number) => (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
export const hrs = (h: number) => h.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const dateDE = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
export const timeDE = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
export const localISODate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const toLocalInput = (d: Date) => `${localISODate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
export const typeLabel: Record<AbsenceType, string> = { vacation: 'Urlaub', sick: 'Krank', other: 'Sonstiges' };
export const statusLabel: Record<AbsenceStatus, string> = { pending: 'Offen', approved: 'Genehmigt', rejected: 'Abgelehnt', cancelled: 'Storniert' };
export const roleLabel: Record<Role, string> = { admin: 'Admin', manager: 'Teamleitung', employee: 'Mitarbeiter' };
export const isPriv = (u: Me) => u.role !== 'employee';
