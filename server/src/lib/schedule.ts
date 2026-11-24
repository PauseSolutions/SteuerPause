export interface Schedule {
  validFrom: string;
  weeklyHours: number;
}

/** Wochenstunden an einem Tag; vor dem ersten Eintrag gilt der erste Wert */
export function weeklyHoursOn(list: Schedule[], date: string): number {
  const sorted = [...list].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  if (sorted.length === 0) return 0;
  let hit = sorted[0]!;
  for (const s of sorted) if (s.validFrom <= date) hit = s;
  return hit.weeklyHours;
}
