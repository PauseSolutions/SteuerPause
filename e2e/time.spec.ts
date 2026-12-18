import { expect, test } from '@playwright/test';
import { ADMIN, login } from './helpers';

test('Zeiterfassung: Pausenpflicht im Dialog, Eintrag wird gespeichert und angezeigt', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.getByRole('link', { name: 'Zeiterfassung' }).click();
  await expect(page.locator('.fc-timegrid')).toBeVisible();

  await page.getByRole('button', { name: 'Erfassen' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('Beginn', { exact: true }).fill('08:00');
  await dialog.getByLabel('Ende', { exact: true }).fill('16:00');

  // 8 Stunden ohne Pause: Fehler-Kachel, Speichern gesperrt
  await expect(dialog.getByText(/8:00 Std\. am Stück ohne Pause/).first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Speichern' })).toBeDisabled();

  // Pause eintragen: Fehler verschwindet, Vorschau zeigt zwei Einträge
  await dialog.getByLabel('Pausenbeginn 1').fill('12:00');
  await dialog.getByLabel('Pausendauer 1 in Minuten').fill('30');
  await expect(dialog.getByText(/am Stück ohne Pause/)).toHaveCount(0);
  await expect(dialog.getByText('Wird als 2 Einträge erfasst: 08:00–12:00 und 12:30–16:00')).toBeVisible();
  // Mandant per Suchfeld wählen (Intern), Leistung per Chip
  await dialog.getByRole('combobox', { name: 'Mandant' }).click();
  await dialog.getByRole('option', { name: /Intern/ }).first().click();
  await dialog.getByRole('radio', { name: /Schulung/ }).click();
  await dialog.getByLabel('Beschreibung', { exact: false }).fill('E2E-Test');
  await dialog.getByRole('button', { name: 'Speichern' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.fc-timegrid-event:not(.fc-bg-event)')).toHaveCount(2);
  await expect(page.locator('.dh-h').filter({ hasText: '7:30 h' })).toBeVisible(); // Tagessumme netto
});
