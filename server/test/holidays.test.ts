import { describe, expect, it } from 'vitest';
import { easterSunday, fmt, holidaysFor, STATE_CODES, workingDays } from '../src/lib/holidays.js';

const dates = (y: number, s: string) => holidaysFor(y, s).map((h) => h.date);

describe('Feiertage', () => {
  it('berechnet Ostern korrekt', () => {
    expect(fmt(easterSunday(2024))).toBe('2024-03-31');
    expect(fmt(easterSunday(2025))).toBe('2025-04-20');
    expect(fmt(easterSunday(2026))).toBe('2026-04-05');
  });

  it('bundesweite Feiertage gelten in allen Ländern', () => {
    for (const s of STATE_CODES) {
      const d = dates(2026, s);
      for (const x of ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-01', '2026-05-14', '2026-05-25', '2026-10-03', '2026-12-25', '2026-12-26'])
        expect(d, `${s} ${x}`).toContain(x);
    }
  });

  it('Landesfeiertage', () => {
    expect(dates(2026, 'BY')).toContain('2026-01-06');
    expect(dates(2026, 'BY')).toContain('2026-06-04'); // Fronleichnam
    expect(dates(2026, 'BY')).toContain('2026-11-01');
    expect(dates(2026, 'NI')).not.toContain('2026-06-04');
    expect(dates(2026, 'BE')).toContain('2026-03-08');
    expect(dates(2026, 'MV')).toContain('2026-03-08');
    expect(dates(2022, 'MV')).not.toContain('2022-03-08');
    expect(dates(2026, 'TH')).toContain('2026-09-20');
    expect(dates(2026, 'SN')).toContain('2026-11-18'); // Buß- und Bettag
    expect(dates(2025, 'SN')).toContain('2025-11-19');
    expect(dates(2026, 'SL')).toContain('2026-08-15');
    expect(dates(2026, 'NW')).not.toContain('2026-10-31');
    expect(dates(2026, 'HH')).toContain('2026-10-31');
    expect(dates(2017, 'NW')).toContain('2017-10-31');
    expect(dates(2025, 'BE')).toContain('2025-05-08');
    expect(dates(2026, 'BE')).not.toContain('2026-05-08');
  });

  it('zählt Arbeitstage ohne Wochenende und Feiertage', () => {
    // Mo 2026-12-21 bis Fr 2026-12-25 → 25.12. ist Feiertag
    expect(workingDays('2026-12-21', '2026-12-25', 'NW')).toHaveLength(4);
    expect(workingDays('2026-12-21', '2026-12-27', 'NW')).toHaveLength(4);
    // Brückentag per Betriebsferien
    expect(workingDays('2026-12-21', '2026-12-25', 'NW', new Set(['2026-12-23']))).toHaveLength(3);
    // Jahreswechsel
    expect(workingDays('2026-12-28', '2027-01-01', 'BY')).toHaveLength(4);
  });
});
