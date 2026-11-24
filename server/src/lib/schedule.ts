export interface Schedule {
  validFrom: string;
  /** Sollzeit pro Woche … */
  weeklyHours?: number | null;
  /** … oder pro Monat (Monatskontingent) */
  monthlyHours?: number | null;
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
