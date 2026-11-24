import { describe, expect, it } from 'vitest';
import { absenceBadge, dateDE, hm, hoursLabel, hrs, isPartTime, localISODate, parseWorkdays, signed, workdaysLabel, workdaysOn } from '../src/api';

describe('Arbeitstage (Teilzeit)', () => {
  it('parst und beschriftet', () => {
    expect([...parseWorkdays('2345')]).toEqual([2, 3, 4, 5]);
    expect([...parseWorkdays('')]).toEqual([]); // leer = arbeitet nie
    expect([...parseWorkdays(null)]).toEqual([1, 2, 3, 4, 5]);
    expect(workdaysLabel('12345')).toBe('Mo–Fr');
    expect(workdaysLabel('2345')).toBe('Di–Fr');
    expect(workdaysLabel('135')).toBe('Mo, Mi, Fr');
    expect(isPartTime('2345')).toBe(true);
    expect(isPartTime('12345')).toBe(false);
    expect(isPartTime(undefined)).toBe(false);
  });

  it('wählt die am Datum gültigen Arbeitstage', () => {
    const entry = { userId: 'u', schedule: [{ validFrom: '2026-01-01', workdays: '12345' }, { validFrom: '2026-07-01', workdays: '2345' }] };
    expect([...workdaysOn(entry, '2026-03-01')]).toEqual([1, 2, 3, 4, 5]);
    expect([...workdaysOn(entry, '2026-07-01')]).toEqual([2, 3, 4, 5]);
    expect([...workdaysOn(undefined, '2026-07-01')]).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('Anzeige-Status von Abwesenheiten', () => {
  const sick = (sickNote: object | null) => absenceBadge({ type: 'sick', status: 'approved', sickNote: sickNote as never });
  it('Krankmeldung ist nie „genehmigt“', () => {
    expect(sick(null)).toEqual({ cls: 'rejected', label: 'Krank gemeldet' });
    expect(sick({ required: false, confirmed: false })).toEqual({ cls: 'rejected', label: 'Krank gemeldet' });
  });
  it('AU ausstehend / bestätigt', () => {
    expect(sick({ required: true, confirmed: false }).label).toBe('AU ausstehend');
    expect(sick({ required: true, confirmed: true })).toEqual({ cls: 'approved', label: 'AU bestätigt' });
  });
  it('Urlaub: normale Status', () => {
    expect(absenceBadge({ type: 'vacation', status: 'approved' }).label).toBe('Genehmigt');
    expect(absenceBadge({ type: 'vacation', status: 'pending' }).label).toBe('Offen');
    expect(absenceBadge({ type: 'vacation', status: 'cancelled' }).label).toBe('Storniert');
  });
});

describe('Formatierung (de-DE)', () => {
  it('Stunden und Zeiten', () => {
    expect(hm(1.75)).toBe('1:45');
    expect(hm(0)).toBe('0:00');
    expect(hrs(7.5)).toBe('7,50');
    expect(signed(2)).toBe('+2,00');
    expect(signed(-2.5)).toBe('-2,50');
    expect(hoursLabel({ weeklyHours: 40, monthlyHours: null })).toBe('40 Std./Woche');
    expect(hoursLabel({ weeklyHours: null, monthlyHours: 43.5 })).toBe('43,5 Std./Monat');
  });
  it('Datum', () => {
    expect(localISODate(new Date(2026, 10, 24))).toBe('2026-11-24');
    expect(dateDE('2026-11-24')).toContain('24.11.2026');
  });
});
