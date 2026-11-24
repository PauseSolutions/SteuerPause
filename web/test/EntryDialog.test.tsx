import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EntryDialog } from '../src/pages/time/EntryDialog';

const day = (h: number, m = 0) => new Date(2026, 10, 24, h, m); // 24.11.2026 (Dienstag)
const setup = (offDay?: (d: string) => boolean) => {
  const onSave = vi.fn();
  render(<EntryDialog init={{ start: day(8), end: day(16) }} projects={[]} offDay={offDay} onClose={() => {}} onSave={onSave} pending={false} error={null} />);
  const save = () => screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement;
  const type = (label: string, value: string) => { const el = screen.getByLabelText(label) as HTMLInputElement; fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
  return { onSave, save, type };
};

describe('Dialog „Zeit erfassen“: Live-Prüfung der Pausen', () => {
  it('8 Stunden ohne Pause: rote Fehler-Kachel, Speichern gesperrt', () => {
    const { save } = setup();
    expect(screen.getByText(/08:00–16:00: 8:00 Std\. am Stück ohne Pause/)).toBeTruthy();
    expect(save().disabled).toBe(true);
  });

  it('mit einer Pause verschwindet der Fehler dynamisch, Speichern ist möglich und sendet die Pausen', () => {
    const { save, type, onSave } = setup();
    type('Pausenbeginn 1', '12:00');
    fireEvent.change(screen.getByLabelText('Pausendauer 1 in Minuten'), { target: { value: '30' } });
    expect(screen.queryByText(/am Stück ohne Pause/)).toBeNull();
    expect(save().disabled).toBe(false);
    expect(screen.getByText(/Wird als 2 Einträge erfasst: 08:00–12:00 und 12:30–16:00/)).toBeTruthy();
    fireEvent.click(save());
    expect(onSave).toHaveBeenCalledTimes(1);
    const body = onSave.mock.calls[0]![0] as { breaks: { minutes: number }[] };
    expect(body.breaks).toHaveLength(1);
    expect(body.breaks[0]!.minutes).toBe(30);
  });

  it('weitere Pause hinzufügen und wieder entfernen', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /Weitere Pause/ }));
    expect(screen.getByLabelText('Pausenbeginn 2')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Pause entfernen' })[1]!);
    expect(screen.queryByLabelText('Pausenbeginn 2')).toBeNull();
  });

  it('freier Wochentag (Teilzeit): Hinweis auf Plusstunden', () => {
    setup((d) => d === '2026-11-24');
    expect(screen.getByText(/Laut Sollzeit ist an diesem Tag kein Arbeitstag/)).toBeTruthy();
  });
});
