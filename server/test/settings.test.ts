import { describe, expect, it } from 'vitest';
import { effectiveLock, type Settings } from '../src/lib/settings.js';
import { weeklyHoursOn } from '../src/lib/schedule.js';

const base: Settings = { id: 1, lockedUntil: null, overtimeStart: null, pastDaysLimit: null, futureDaysLimit: null, chefBypassLock: false, sickNoteAfterDays: 3, companyName: 'Steuer-Pause', companyState: 'NW', defaultDay: { start: '08:00', end: '16:30', breakAt: '12:00', breakMin: 30 }, notifyNewRequest: true, notifyDecision: true, mailSender: null, appUrl: null, mailLastError: null, mailLastAt: null };

describe('effectiveLock', () => {
  it('ohne Einstellung keine Sperre', () => expect(effectiveLock(base, '2026-11-24')).toBeNull());
  it('manuelles Datum', () => expect(effectiveLock({ ...base, lockedUntil: '2026-09-30' }, '2026-11-24')).toBe('2026-09-30'));
  it('Rückwirkungsgrenze: heute und die letzten N Tage bleiben offen', () => {
    const s = { ...base, pastDaysLimit: 7 };
    expect(effectiveLock(s, '2026-11-24')).toBe('2026-11-16'); // 17. Nov. (7 Tage zurück) ist noch offen
    expect(effectiveLock({ ...base, pastDaysLimit: 0 }, '2026-11-24')).toBe('2026-11-23');
    expect(effectiveLock(s, '2027-01-03')).toBe('2026-12-26'); // über den Jahreswechsel
  });
  it('nimmt das spätere von manuellem Datum und Rückwirkungsgrenze', () => {
    const s = { ...base, pastDaysLimit: 7, lockedUntil: '2026-11-20' };
    expect(effectiveLock(s, '2026-11-24')).toBe('2026-11-20');
    expect(effectiveLock({ ...s, lockedUntil: '2026-10-31' }, '2026-11-24')).toBe('2026-11-16');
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
