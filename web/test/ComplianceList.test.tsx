import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComplianceList } from '../src/components/ComplianceList';

const renderWith = (payload: unknown) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ComplianceList days={30} userId="u1" /></QueryClientProvider>);
};
afterEach(() => vi.unstubAllGlobals());

describe('ComplianceList (Hinweise nach Arbeitszeitgesetz)', () => {
  it('zeigt Verstöße mit Bezeichnung und Arbeitszeit', async () => {
    renderWith({ issues: [{ userId: 'u1', userName: 'Eva', date: '2026-11-20', code: 'break_short', message: 'Pause zu kurz: 20 statt mindestens 30 Minuten', workHours: 7.17 }] });
    expect(await screen.findByText('Pause zu kurz')).toBeTruthy();
    expect(screen.getByText(/20 statt mindestens 30 Minuten/)).toBeTruthy();
    expect(screen.getByText(/7,17 h/)).toBeTruthy();
  });

  it('ohne Verstöße: positive Meldung', async () => {
    renderWith({ issues: [] });
    expect(await screen.findByText(/Keine Auffälligkeiten/)).toBeTruthy();
  });
});
