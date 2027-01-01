import { expect, test } from '@playwright/test';
import { ADMIN, api, login } from './helpers';

test('Danger Zone: Boards zurücksetzen verlangt Passwort und Bestätigungswort', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await api(page.request, 'POST', '/boards', { name: 'Zum Löschen', visibility: 'private' });
  await page.goto('/einstellungen/danger-zone');
  const row = page.locator('.danger-row', { hasText: 'Aufgaben-Boards' });
  await expect(row.locator('.badge')).not.toHaveText('0');
  await row.getByRole('button', { name: /Zurücksetzen/ }).click();
  const dlg = page.getByRole('dialog');
  const go = dlg.getByRole('button', { name: 'Endgültig zurücksetzen' });
  await expect(go).toBeDisabled();
  await dlg.getByLabel('Dein Passwort').fill('falsch-falsch-123');
  await dlg.getByLabel(/ZURÜCKSETZEN/).fill('ZURÜCKSETZEN');
  await go.click();
  await expect(dlg.getByRole('alert').last()).toContainText('Passwort falsch');
  await dlg.getByLabel('Dein Passwort').fill(ADMIN.password);
  await go.click();
  await expect(page.locator('.toasts')).toContainText('Zurückgesetzt');
  await expect(row.locator('.badge')).toHaveText('0');
  await page.screenshot({ path: '/tmp/claude-0/s/267176317827/scratchpad/danger.png' });
});
