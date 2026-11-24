import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { WorkdayChips } from '../src/pages/admin/shared';

function Harness({ initial }: { initial: string }) {
  const [v, setV] = useState(initial);
  return (<><WorkdayChips value={v} onChange={setV} /><output>{v}</output></>);
}

describe('WorkdayChips (Arbeitstage wählen)', () => {
  it('zeigt Mo–Fr als gewählt und schaltet Tage um', () => {
    render(<Harness initial="12345" />);
    expect(screen.getByRole('button', { name: 'Mo' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Sa' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Mo' })); // Montag ab
    fireEvent.click(screen.getByRole('button', { name: 'Sa' })); // Samstag an
    expect(screen.getByRole('status').textContent).toBe('23456');
  });

  it('alle Tage lassen sich abwählen (arbeitet nie, z. B. Freelancer)', () => {
    render(<Harness initial="2" />);
    fireEvent.click(screen.getByRole('button', { name: 'Di' }));
    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Di' }).getAttribute('aria-pressed')).toBe('false');
  });
});
