import { expect, test } from '@playwright/test';
import { ADMIN, login } from './helpers';

test.describe('Anmeldung und Rechtliches', () => {
  test('Impressum und Datenschutz sind ohne Anmeldung erreichbar', async ({ page }) => {
    await page.goto('/impressum');
    await expect(page.getByRole('heading', { name: 'Impressum' })).toBeVisible();
    await page.goto('/datenschutz');
    await expect(page.getByRole('heading', { name: 'Datenschutzhinweise' })).toBeVisible();
  });

  test('falsches Passwort zeigt eine Fehlermeldung', async ({ page }) => {
    await page.goto('/');
    await page.fill('input[name=email]', ADMIN.email);
    await page.fill('input[name=password]', 'falsch-falsch');
    await page.click('button.primary');
    await expect(page.getByText('E-Mail oder Passwort falsch')).toBeVisible();
  });

  test('Anmelden zeigt die Übersicht, Abmelden führt sofort zur Anmeldeseite', async ({ page }) => {
    await login(page, ADMIN.email, ADMIN.password);
    await expect(page.getByRole('heading', { name: 'Übersicht' })).toBeVisible();
    await page.getByRole('button', { name: 'Abmelden' }).click();
    await expect(page.locator('input[name=email]')).toBeVisible();
    await page.reload();
    await expect(page.locator('input[name=email]')).toBeVisible(); // Sitzung ist wirklich beendet
  });
});
