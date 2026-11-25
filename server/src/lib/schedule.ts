export interface Schedule {
  validFrom: string;
  /** Sollzeit pro Woche … */
  weeklyHours?: number | null;
  /** … oder pro Monat (Monatskontingent) */
  monthlyHours?: number | null;
  /** Arbeitstage als ISO-Wochentage (1 = Mo … 7 = So), Standard Mo–Fr */
  workdays?: string | null;
  /** Urlaub wird auf diese Wochentage gerechnet; null/nicht gesetzt = wie `workdays` */
  vacationWeekdays?: string | null;
}

/** Der am Datum gültige Sollzeit-Eintrag; vor dem ersten Eintrag gilt der erste */
export function scheduleOn<T extends Schedule>(list: T[], date: string): T | null {
  const sorted = [...list].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  if (sorted.length === 0) return null;
  let hit = sorted[0]!;
  for (const s of sorted) if (s.validFrom <= date) hit = s;
  return hit;
}

/** Wochenstunden an einem Tag (0, wenn dort ein Monatskontingent gilt) */
export const weeklyHoursOn = (list: Schedule[], date: string): number => scheduleOn(list, date)?.weeklyHours ?? 0;

export const DEFAULT_WORKDAYS = '12345';
const NAMES = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

/** '2345' → Menge {2,3,4,5}; nicht gesetzt → Mo–Fr; leerer Text '' = arbeitet nie (keine Arbeitstage, z. B. Freelancer) */
export function parseWorkdays(s: string | null | undefined): Set<number> {
  if (s == null) return new Set([1, 2, 3, 4, 5]);
  return new Set(s.split('').map(Number).filter((n) => n >= 1 && n <= 7));
}

/** Normalisiert (sortiert, ohne Doppelte): '5432' → '2345' */
export const normalizeWorkdays = (s: string) => [...new Set(s.split(''))].sort().join('');

/** '2345' → 'Di–Fr', '135' → 'Mo, Mi, Fr', '12345' → 'Mo–Fr' */
export function workdaysLabel(s: string | null | undefined): string {
  const days = [...parseWorkdays(s)].sort((a, b) => a - b);
  if (days.length === 0) return 'keine';
  const contiguous = days.every((d, i) => i === 0 || d === days[i - 1]! + 1);
  if (days.length > 2 && contiguous) return `${NAMES[days[0]! - 1]}–${NAMES[days.at(-1)! - 1]}`;
  return days.map((d) => NAMES[d - 1]).join(', ');
}

/** Wochentage, die an einem Datum Arbeitstage sind – nach dem dort gültigen Sollzeit-Eintrag */
export function workdayLookup(list: Schedule[]): (date: string) => Set<number> {
  const cache = new Map<string, Set<number>>();
  return (date) => {
    const w = scheduleOn(list, date)?.workdays ?? DEFAULT_WORKDAYS;
    let set = cache.get(w);
    if (!set) cache.set(w, (set = parseWorkdays(w)));
    return set;
  };
}

/** Wochentage, auf die Urlaub gerechnet wird – nach dem am Datum gültigen Sollzeit-Eintrag (Standard: die Arbeitstage) */
export function vacationLookup(list: Schedule[]): (date: string) => Set<number> {
  const cache = new Map<string, Set<number>>();
  return (date) => {
    const sch = scheduleOn(list, date);
    const w = sch?.vacationWeekdays ?? sch?.workdays ?? DEFAULT_WORKDAYS;
    let set = cache.get(w);
    if (!set) cache.set(w, (set = parseWorkdays(w)));
    return set;
  };
}
