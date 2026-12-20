import { describe, expect, it } from 'vitest';
import { STANDARD_SERVICES } from '../src/data/standard-services.js';
import { rateText } from '../src/lib/stbvvRate.js';

describe('Gebührenrahmen als Bruch laut Verordnung', () => {
  it('Zehntel und Zwanzigstel', () => {
    expect(rateText(3, 10)).toBe('3/10');
    expect(rateText(3.25, 20)).toBe('6,5/20'); // Mittelsatz § 27 StBVV: (1/20 + 12/20) / 2
    expect(rateText(0.5, 20)).toBe('1/20');
    expect(rateText(6, 20)).toBe('12/20');
  });
  it('§ 27 Abs. 1 StBVV ist als 1/20 bis 12/20 hinterlegt (gespeichert in Zehnteln)', () => {
    const s = STANDARD_SERVICES.find((x) => x.key === '27-1')!;
    expect(s.rateBase).toBe(20);
    expect(rateText(s.tenthFrom!, s.rateBase)).toBe('1/20');
    expect(rateText(s.tenthTo!, s.rateBase)).toBe('12/20');
  });
  it('alle Leistungen mit Zwanzigstel-Rahmen laut Gesetz', () => {
    const keys = STANDARD_SERVICES.filter((x) => x.rateBase === 20).map((x) => x.key).sort();
    expect(keys).toEqual(['24-10', '24-11', '24-11a', '24-14', '24-15', '24-a4', '27-1', '33-4']);
  });
});
