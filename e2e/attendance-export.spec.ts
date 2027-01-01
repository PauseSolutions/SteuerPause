import { expect, test } from '@playwright/test';
import { ADMIN, login } from './helpers';

test('Übersicht: Export-Symbol öffnet Monatsauswahl, PDF-Download (Chef: für alle)', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.goto('/start');
  const month = new Date().toISOString().slice(0, 7);
  await page.getByRole('button', { name: 'Export Anwesenheitsliste' }).click();
  const pop = page.getByRole('dialog', { name: 'Export Anwesenheitsliste' });
  await pop.getByRole('button', { name: 'Monat', exact: true }).click();
  await pop.getByRole('button', { name: /^Vorheriges Jahr$/ }).click();
  await pop.getByRole('button', { name: /^Nächstes Jahr$/ }).click();
  await pop.getByLabel(new RegExp(`\\d{4}$`)).nth(Number(month.slice(5)) - 1).click();
  await pop.getByLabel('Mitarbeiter').selectOption('all');
  await page.screenshot({ path: '/tmp/claude-0/s/267176317827/scratchpad/dash.png' });
  const [dl] = await Promise.all([page.waitForEvent('download'), pop.getByRole('link', { name: /PDF herunterladen/ }).click()]);
  expect(dl.suggestedFilename()).toMatch(new RegExp(`^Anwesenheitsliste_${month}_.+\\.pdf$`));
});
