import { describe, expect, it } from 'vitest';
import { checkBreaks, fromMin, segmentsText, toMin } from '../src/pages/time/breaks';

describe('Zeit-Umrechnung', () => {
  it('HH:MM ⇄ Minuten', () => {
    expect(toMin('07:15')).toBe(435);
    expect(fromMin(435)).toBe('07:15');
    expect(fromMin(toMin('23:59'))).toBe('23:59');
  });
});

describe('Pausen-Prüfung im Erfassungs-Dialog (Arbeitszeitgesetz)', () => {
  it('bis 6 Stunden ohne Pause ist in Ordnung', () => {
    const r = checkBreaks('08:00', '14:00', []);
    expect(r.issues).toEqual([]);
    expect(r.notes).toEqual([]);
    expect(r.segs).toHaveLength(1);
  });

  it('mehr als 6 Stunden am Stück ohne Pause ist ein Fehler mit genauem Zeitraum', () => {
    const r = checkBreaks('07:15', '22:45', []);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toContain('07:15–22:45');
    expect(r.issues[0]).toContain('15:30 Std.');
  });

  it('eine Pause teilt den Block; der längere Rest ist weiterhin ein Fehler', () => {
    const r = checkBreaks('07:15', '22:45', [{ at: '12:00', min: 30 }]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toContain('12:30–22:45'); // 10:15 Std. am Stück
    expect(r.segs.map((s) => [s.from, s.to])).toEqual([[435, 720], [750, 1365]]);
  });

  it('zwei Pausen beheben den Fehler; über 10 Stunden gibt nur einen Hinweis', () => {
    const r = checkBreaks('07:15', '22:45', [{ at: '12:00', min: 30 }, { at: '17:00', min: 30 }]);
    expect(r.issues).toEqual([]);
    expect(r.notes.join()).toMatch(/Mehr als 10 Stunden/);
    expect(segmentsText(r.segs)).toBe('07:15–12:00 und 12:30–17:00 und 17:30–22:45');
  });

  it('zu kurze Pause: Hinweis (30 Min. ab 6 h, 45 Min. ab 9 h), kein Fehler', () => {
    const r = checkBreaks('08:00', '15:30', [{ at: '12:00', min: 20 }]); // 7:10 h Arbeit, 20 Min. Pause
    expect(r.issues).toEqual([]);
    expect(r.notes[0]).toMatch(/mindestens 30 Minuten/);
    const r2 = checkBreaks('08:00', '18:30', [{ at: '12:00', min: 30 }]); // 10 h Arbeit → 45 Min.
    expect(r2.notes.join()).toMatch(/45 Minuten/);
  });

  it('Pausen unter 15 Minuten unterbrechen die Arbeit nicht', () => {
    const r = checkBreaks('08:00', '16:00', [{ at: '12:00', min: 10 }]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toContain('08:00–16:00');
  });

  it('ungültige Eingaben: Ende vor Beginn, Pause außerhalb, ohne Beginn, Überschneidung', () => {
    expect(checkBreaks('10:00', '09:00', []).issues[0]).toMatch(/Ende muss nach dem Beginn/);
    expect(checkBreaks('08:00', '12:00', [{ at: '07:00', min: 30 }]).issues[0]).toMatch(/muss nach dem Beginn/);
    expect(checkBreaks('08:00', '12:00', [{ at: '11:45', min: 30 }]).issues[0]).toMatch(/muss vor dem Ende/);
    expect(checkBreaks('08:00', '16:00', [{ at: '', min: 30 }]).issues[0]).toMatch(/wann sie beginnt/);
    const overlap = checkBreaks('08:00', '20:00', [{ at: '12:00', min: 60 }, { at: '12:30', min: 15 }]);
    expect(overlap.issues[0]).toMatch(/2\. Pause/);
  });

  it('Pausen ohne Minuten werden ignoriert', () => {
    expect(checkBreaks('08:00', '12:00', [{ at: '', min: 0 }]).issues).toEqual([]);
  });
});
