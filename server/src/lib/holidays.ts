/**
 * Gesetzliche Feiertage je Bundesland – reine Berechnung, keine externe Abhängigkeit.
 * Nicht abgebildet: nur regional gültige Feiertage innerhalb eines Landes
 * (z. B. Mariä Himmelfahrt in Bayern, Fronleichnam in Teilen von SN/TH,
 * Augsburger Friedensfest). Dafür gibt es die betrieblichen freien Tage.
 */

export const STATES = {
  BW: 'Baden-Württemberg',
  BY: 'Bayern',
  BE: 'Berlin',
  BB: 'Brandenburg',
  HB: 'Bremen',
  HH: 'Hamburg',
  HE: 'Hessen',
  MV: 'Mecklenburg-Vorpommern',
  NI: 'Niedersachsen',
  NW: 'Nordrhein-Westfalen',
  RP: 'Rheinland-Pfalz',
  SL: 'Saarland',
  SN: 'Sachsen',
  ST: 'Sachsen-Anhalt',
  SH: 'Schleswig-Holstein',
  TH: 'Thüringen',
} as const;

export type StateCode = keyof typeof STATES;
export const STATE_CODES = Object.keys(STATES) as StateCode[];

export interface Holiday {
  date: string; // YYYY-MM-DD
  name: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const fmt = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const parseDate = (s: string) => {
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
};
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/** Ostersonntag (Gaußsche Osterformel in der Variante nach Meeus/Jones/Butcher) */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

/** Mittwoch vor dem 23. November */
function bussUndBettag(year: number): Date {
  let d = new Date(Date.UTC(year, 10, 22));
  while (d.getUTCDay() !== 3) d = addDays(d, -1);
  return d;
}

const cache = new Map<string, Holiday[]>();

export function holidaysFor(year: number, state: string): Holiday[] {
  const key = `${year}-${state}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const s = state as StateCode;
  const easter = easterSunday(year);
  const list: Holiday[] = [];
  const add = (date: Date | string, name: string, when: boolean | StateCode[] = true) => {
    const ok = Array.isArray(when) ? when.includes(s) : when;
    if (ok) list.push({ date: typeof date === 'string' ? date : fmt(date), name });
  };
  const fixed = (m: number, d: number) => `${year}-${pad(m)}-${pad(d)}`;

  add(fixed(1, 1), 'Neujahr');
  add(fixed(1, 6), 'Heilige Drei Könige', ['BW', 'BY', 'ST']);
  add(fixed(3, 8), 'Internationaler Frauentag', ['BE', ...(year >= 2023 ? (['MV'] as StateCode[]) : [])]);
  add(addDays(easter, -2), 'Karfreitag');
  add(easter, 'Ostersonntag', ['BB']);
  add(addDays(easter, 1), 'Ostermontag');
  add(fixed(5, 1), 'Tag der Arbeit');
  add(fixed(5, 8), 'Tag der Befreiung', year === 2020 || year === 2025 ? ['BE'] : false);
  add(addDays(easter, 39), 'Christi Himmelfahrt');
  add(addDays(easter, 49), 'Pfingstsonntag', ['BB']);
  add(addDays(easter, 50), 'Pfingstmontag');
  add(addDays(easter, 60), 'Fronleichnam', ['BW', 'BY', 'HE', 'NW', 'RP', 'SL']);
  add(fixed(8, 15), 'Mariä Himmelfahrt', ['SL']);
  add(fixed(9, 20), 'Weltkindertag', year >= 2019 ? ['TH'] : false);
  add(fixed(10, 3), 'Tag der Deutschen Einheit');
  const reformationStates: StateCode[] = ['BB', 'MV', 'SN', 'ST', 'TH'];
  if (year >= 2018) reformationStates.push('HB', 'HH', 'NI', 'SH');
  add(fixed(10, 31), 'Reformationstag', year === 2017 ? true : reformationStates);
  add(fixed(11, 1), 'Allerheiligen', ['BW', 'BY', 'NW', 'RP', 'SL']);
  add(bussUndBettag(year), 'Buß- und Bettag', ['SN']);
  add(fixed(12, 25), '1. Weihnachtstag');
  add(fixed(12, 26), '2. Weihnachtstag');

  list.sort((a, b) => a.date.localeCompare(b.date));
  cache.set(key, list);
  return list;
}

export const isWeekend = (d: Date) => d.getUTCDay() === 0 || d.getUTCDay() === 6;

/**
 * Arbeitstage (standardmäßig Mo–Fr, bei Teilzeit die individuellen Wochentage; ohne Feiertage) zwischen from und to (inklusive).
 * `extraOff` = Menge zusätzlicher freier Tage (YYYY-MM-DD), z. B. Betriebsferien.
 */
export const isoWeekday = (d: Date) => d.getUTCDay() || 7; // 1 = Mo … 7 = So
const MON_FRI: ReadonlySet<number> = new Set([1, 2, 3, 4, 5]);

export function workingDays(
  from: string,
  to: string,
  state: string,
  extraOff: Set<string> = new Set(),
  /** Arbeitstage je Datum (Teilzeit); Standard Mo–Fr */
  weekdays?: (date: string) => ReadonlySet<number>,
): string[] {
  const out: string[] = [];
  const end = parseDate(to);
  const holidays = new Map<number, Set<string>>();
  for (let d = parseDate(from); d <= end; d = addDays(d, 1)) {
    if (!(weekdays ? weekdays(fmt(d)) : MON_FRI).has(isoWeekday(d))) continue;
    const y = d.getUTCFullYear();
    if (!holidays.has(y)) holidays.set(y, new Set(holidaysFor(y, state).map((h) => h.date)));
    const iso = fmt(d);
    if (holidays.get(y)!.has(iso) || extraOff.has(iso)) continue;
    out.push(iso);
  }
  return out;
}
