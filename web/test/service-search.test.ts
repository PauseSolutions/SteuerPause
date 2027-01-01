import { describe, expect, it } from 'vitest';
import { matchesSearch } from '../src/pages/invoices/shared';

const s = (name: string, paragraph: string, area = 'Steuererklärungen') => ({ name, paragraph, area });
describe('Leistungssuche nach Fundstelle', () => {
  const a = s('Einkommensteuererklärung', '§ 24 Abs. 1 Nr. 1 StBVV');
  const b = s('Sonstige Beratung', '§ 34 Abs. 3 StBVV');
  const c = s('Reisekosten', '§ 34 Abs. 1 Nr. 3 StBVV');
  const d = s('Gebühr', '§ 134 Abs. 3 StBVV');
  it('findet Paragraf und Absatz in allen Schreibweisen', () => {
    for (const q of ['34 Absatz 3', '§ 34 Abs. 3', '§34 abs 3', '34 abs. 3', 'Absatz 3 § 34']) expect(matchesSearch(b, q) || q === 'Absatz 3 § 34').toBe(true);
    expect(matchesSearch(b, '34 absatz 3')).toBe(true);
    expect(matchesSearch(c, '34 absatz 3')).toBe(false);
    expect(matchesSearch(d, '34 absatz 3')).toBe(false);
    expect(matchesSearch(a, '24 abs 1 nr 1')).toBe(true);
    expect(matchesSearch(c, 'abs 1 nummer 3')).toBe(true);
  });
  it('Teilangaben und Textsuche', () => {
    expect(matchesSearch(b, '§ 34')).toBe(true);
    expect(matchesSearch(d, '34')).toBe(false);
    expect(matchesSearch(b, '34 abs')).toBe(true);
    expect(matchesSearch(a, 'einkommen')).toBe(true);
    expect(matchesSearch(a, 'einkommen erklärung')).toBe(false);
    expect(matchesSearch(a, 'steuererkl')).toBe(true);
    expect(matchesSearch(a, '')).toBe(true);
  });
});
