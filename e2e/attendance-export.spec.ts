import { expect, test } from '@playwright/test';
import { ADMIN, login } from './helpers';

test('Übersicht: Anwesenheitsliste als PDF herunterladen (Chef: für alle)', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.goto('/start');
  const month = new Date().toISOString().slice(0, 7);
  const card = page.locator('.card', { hasText: 'Export: Anwesenheitsliste' });
  await card.getByLabel('Monat').fill(month);
  await card.getByLabel('Mitarbeiter').selectOption('all');
  const [dl] = await Promise.all([page.waitForEvent('download'), card.getByRole('link', { name: /PDF herunterladen/ }).click()]);
  expect(dl.suggestedFilename()).toMatch(new RegExp(`^Anwesenheitsliste_${month}_.+\\.pdf$`));
  await page.screenshot({ path: '/tmp/claude-0/s/267176317827/scratchpad/dash.png' });
});
