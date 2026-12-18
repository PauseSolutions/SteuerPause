import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/pages/time/ClientPicker', () => ({
  ClientPicker: ({ onChange }: { onChange: (c: unknown) => void }) => <button type="button" onClick={() => onChange({ id: 'c1', kind: 'internal', number: null, name: 'Intern' })}>Mandant wählen</button>,
  ServiceChips: ({ onChange }: { onChange: (id: string) => void }) => <button type="button" onClick={() => onChange('s1')}>Leistung wählen</button>,
  clientText: (c: { name: string }) => c.name,
}));
vi.mock('@tanstack/react-query', async (orig) => ({ ...(await orig<typeof import('@tanstack/react-query')>()), useQuery: () => ({ data: undefined }) }));
import { EntryDialog } from '../src/pages/time/EntryDialog';

const day = (h: number, m = 0) => new Date(2026, 10, 24, h, m); // 24.11.2026 (Dienstag)
const setup = (offDay?: (d: string) => boolean) => {
  const onSave = vi.fn();
  render(<EntryDialog init={{ start: day(8), end: day(16) }} offDay={offDay} onClose={() => {}} onSave={onSave} pending={false} error={null} />);
  const save = () => screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement;
  const type = (label: string, value: string) => { const el = screen.getByLabelText(label) as HTMLInputElement; fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
  return { onSave, save, type };
};

describe('Dialog „Zeit erfassen“: Live-Prüfung der Pausen', () => {
  it('8 Stunden ohne Pause: rote Fehler-Kachel, Speichern gesperrt', () => {
    const { save } = setup();
    expect(screen.getAllByText(/Zwischen 08:00 und 16:00 \(8:00 Std\.\) fehlt eine Pause/).length).toBeGreaterThan(0);
    expect(save().disabled).toBe(true);
  });

  it('mit einer Pause verschwindet der Fehler dynamisch, Speichern ist möglich und sendet die Pausen', () => {
    const { save, type, onSave } = setup();
    fireEvent.click(screen.getByText('Mandant wählen'));
    fireEvent.click(screen.getByText('Leistung wählen'));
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
    expect((onSave.mock.calls[0]![0] as { clientId: string; serviceId: string }).serviceId).toBe('s1');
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

describe('Dialog: Zeit auf Tätigkeiten verteilen', () => {
  it('eine Tätigkeit = ganze Zeit (auch Intern), speicherbar', () => {
    const { save, onSave } = setup();
    fireEvent.change(screen.getByLabelText('Pausendauer 1 in Minuten'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Pausenbeginn 1'), { target: { value: '12:00' } });
    fireEvent.click(screen.getByText('Mandant wählen'));
    fireEvent.click(screen.getByText('Leistung wählen'));
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    expect((onSave.mock.calls[0]![0] as { activities?: unknown }).activities).toBeUndefined();
  });

  it('aufteilen: Summe muss die Arbeitszeit ergeben, Löschen gibt die Zeit zurück', () => {
    const { save } = setup();
    fireEvent.change(screen.getByLabelText('Pausendauer 1 in Minuten'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Pausenbeginn 1'), { target: { value: '12:00' } });
    fireEvent.click(screen.getByText('Mandant wählen'));
    fireEvent.click(screen.getByText('Leistung wählen'));
    fireEvent.click(screen.getByRole('button', { name: /Weitere Tätigkeit/ }));
    expect(screen.getByText(/Verteilt 7:30 von 7:30/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: '15 Minuten mehr' })[0]!);
    expect(screen.getByText(/Verteilt 7:45 von 7:30/)).toBeTruthy();
    expect(save().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Tätigkeit 2 entfernen' }));
    expect(screen.queryByText(/Verteilt/)).toBeNull();
  });
});
