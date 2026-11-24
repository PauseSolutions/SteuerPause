import { describe, expect, it } from 'vitest';
import { workingDays } from '../src/lib/holidays.js';
import { normalizeWorkdays, parseWorkdays, scheduleOn, workdayLookup, workdaysLabel } from '../src/lib/schedule.js';

describe('Arbeitstage (Teilzeit)', () => {
  it('parst und normalisiert', () => {
    expect([...parseWorkdays('2345')]).toEqual([2, 3, 4, 5]);
    expect([...parseWorkdays('')]).toEqual([]); // leer = arbeitet nie (Freelancer)
    expect([...parseWorkdays(null)]).toEqual([1, 2, 3, 4, 5]);
    expect([...parseWorkdays('9x')]).toEqual([]); // nur gültige Ziffern 1–7 zählen
    expect(normalizeWorkdays('5432')).toBe('2345');
    expect(normalizeWorkdays('11335')).toBe('135');
  });

  it('beschriftet lesbar', () => {
    expect(workdaysLabel('12345')).toBe('Mo–Fr');
    expect(workdaysLabel('2345')).toBe('Di–Fr');
    expect(workdaysLabel('135')).toBe('Mo, Mi, Fr');
    expect(workdaysLabel('12')).toBe('Mo, Di');
    expect(workdaysLabel('123456')).toBe('Mo–Sa');
  });

  it('wählt die am Datum gültige Arbeitstage-Angabe (Verlauf)', () => {
    const list = [
      { validFrom: '2026-01-01', weeklyHours: 40, workdays: '12345' },
      { validFrom: '2026-07-01', weeklyHours: 32, workdays: '2345' },
    ];
    const wd = workdayLookup(list);
    expect([...wd('2026-03-01')]).toEqual([1, 2, 3, 4, 5]);
    expect([...wd('2026-07-01')]).toEqual([2, 3, 4, 5]);
    expect([...wd('2025-01-01')]).toEqual([1, 2, 3, 4, 5]); // vor dem ersten Eintrag gilt der erste
    expect(scheduleOn(list, '2026-08-01')?.weeklyHours).toBe(32);
    expect([...workdayLookup([])('2026-01-01')]).toEqual([1, 2, 3, 4, 5]); // ohne Verlauf Standard
  });

  it('zählt Arbeitstage nach den eigenen Wochentagen und lässt Feiertage aus', () => {
    // 2.–13.3.2026 (Mo–Fr ×2): Vollzeit 10, Di–Fr 8, Mo/Mi/Fr 6
    expect(workingDays('2026-03-02', '2026-03-13', 'NW')).toHaveLength(10);
    expect(workingDays('2026-03-02', '2026-03-13', 'NW', new Set(), workdayLookup([{ validFrom: '2026-01-01', workdays: '2345' }]))).toHaveLength(8);
    expect(workingDays('2026-03-02', '2026-03-13', 'NW', new Set(), workdayLookup([{ validFrom: '2026-01-01', workdays: '135' }]))).toHaveLength(6);
    // Samstag als Arbeitstag zählt mit
    expect(workingDays('2026-03-02', '2026-03-08', 'NW', new Set(), workdayLookup([{ validFrom: '2026-01-01', workdays: '6' }]))).toEqual(['2026-03-07']);
    // Karfreitag 3.4.2026 (Fr) entfällt, Ostermontag 6.4. nur wenn Montag Arbeitstag
    const hol = (w: string) => workingDays('2026-03-30', '2026-04-07', 'NW', new Set(), workdayLookup([{ validFrom: '2026-01-01', workdays: w }]));
    expect(hol('12345')).toEqual(['2026-03-30', '2026-03-31', '2026-04-01', '2026-04-02', '2026-04-07']);
    expect(hol('2345')).toEqual(['2026-03-31', '2026-04-01', '2026-04-02', '2026-04-07']);
  });
});
