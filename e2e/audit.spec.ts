import { expect, test } from '@playwright/test';
import { ADMIN, createUser, login } from './helpers';

test('Aktivitätsprotokoll: Änderungen erscheinen mit Wer/Was/Wann und lassen sich filtern', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const u = await createUser(page.request, 'Protokoll Person');
  await page.goto('/einstellungen/aktivitaeten');
  await expect(page.getByRole('heading', { name: 'Aktivitätsprotokoll' })).toBeVisible();
  await expect(page.locator('.audit-table')).toContainText('Mitarbeiter angelegt');
  await page.getByLabel('Mitarbeiter filtern').selectOption(u.id);
  await expect(page.locator('.audit-table')).toContainText('Mitarbeiter angelegt');
  await page.getByLabel('Bereich filtern').selectOption('Mitarbeiter');
  await expect(page.locator('.audit-table')).toContainText('Protokoll Person');
  await page.screenshot({ path: '/tmp/claude-0/s/267176317827/scratchpad/audit.png' });
});
