import { describe, expect, it } from 'vitest';
import { effectiveLock, type Settings } from '../src/lib/settings.js';
import { weeklyHoursOn } from '../src/lib/schedule.js';

const base: Settings = { id: 1, lockedUntil: null, autoLockEnabled: false, autoLockAfterDays: 5, chefBypassLock: false, serviceRequired: false };

describe('effectiveLock', () => {
  it('ohne Einstellung keine Sperre', () => expect(effectiveLock(base, '2026-11-24')).toBeNull());
  it('manuelles Datum', () => expect(effectiveLock({ ...base, lockedUntil: '2026-09-30' }, '2026-11-24')).toBe('2026-09-30'));
  it('Automatik: Vormonat ab dem N. Tag gesperrt', () => {
    const s = { ...base, autoLockEnabled: true, autoLockAfterDays: 5 };
    expect(effectiveLock(s, '2026-11-24')).toBe('2026-10-31');
    expect(effectiveLock(s, '2026-11-05')).toBe('2026-10-31');
    expect(effectiveLock(s, '2026-11-04')).toBe('2026-09-30'); // Vormonat noch offen
    expect(effectiveLock(s, '2027-01-03')).toBe('2026-11-30'); // Jahreswechsel
  });
  it('nimmt das spätere von manuell und automatisch', () => {
    const s = { ...base, autoLockEnabled: true, lockedUntil: '2026-11-15' };
    expect(effectiveLock(s, '2026-11-24')).toBe('2026-11-15');
    expect(effectiveLock({ ...s, lockedUntil: '2026-01-31' }, '2026-11-24')).toBe('2026-10-31');
  });
});

describe('weeklyHoursOn', () => {
  const list = [{ validFrom: '2026-01-01', weeklyHours: 40 }, { validFrom: '2026-07-01', weeklyHours: 30 }];
  it('wählt den gültigen Eintrag', () => {
    expect(weeklyHoursOn(list, '2026-06-30')).toBe(40);
    expect(weeklyHoursOn(list, '2026-07-01')).toBe(30);
    expect(weeklyHoursOn(list, '2025-05-05')).toBe(40); // vor dem ersten Eintrag gilt der erste
    expect(weeklyHoursOn([], '2026-01-01')).toBe(0);
  });
});
