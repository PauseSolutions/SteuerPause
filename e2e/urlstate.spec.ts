import { expect, test } from '@playwright/test';
import { ADMIN, createUser, login } from './helpers';

test('Adresse: Reiter, Monat, Jahr, Ansicht und Filter stehen in der URL und überleben Neuladen', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const u = await createUser(page.request, 'Urs Adresse');

  // Mitarbeiterseite: Reiter + Monat
  await page.goto(`/team/${u.id}`);
  await page.getByRole('tab', { name: 'Zeiten' }).click();
  await expect(page).toHaveURL(/reiter=zeiten/);
  await page.getByRole('button', { name: 'Vorheriger Monat' }).click();
  await expect(page).toHaveURL(/monat=\d{4}-\d{2}/);
  const url = page.url();
  await page.reload();
  expect(page.url()).toBe(url);
  await expect(page.getByRole('tab', { name: 'Zeiten' })).toHaveAttribute('aria-selected', 'true');
  await page.goBack(); // Reiter-Wechsel ist ein Verlaufseintrag
  await page.goto(`/team/${u.id}?reiter=abwesenheiten&jahr=2025`);
  await expect(page.getByRole('tab', { name: 'Abwesenheiten' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: /Abwesenheiten 2025/ })).toBeVisible();

  // Zeiterfassung: Ansicht
  await page.goto('/zeit');
  await page.getByRole('button', { name: 'Tag', exact: true }).click();
  await expect(page).toHaveURL(/ansicht=tag/);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Tag', exact: true })).toHaveClass(/on/);

  // Abwesenheiten: Filter
  await page.goto('/abwesenheiten');
  await page.getByRole('button', { name: /^Krank/ }).click();
  await expect(page).toHaveURL(/art=krank/);
  await page.reload();
  await expect(page.getByRole('button', { name: /^Krank/ })).toHaveAttribute('aria-pressed', 'true');

  // Aufgaben: Liste
  await page.goto('/aufgaben');
  await page.getByRole('button', { name: 'Neues Board' }).click();
  await page.getByLabel('Name des neuen Boards').fill('Adressen-Board');
  await page.getByRole('button', { name: 'Anlegen' }).click();
  await page.getByRole('button', { name: 'Liste', exact: true }).click();
  await expect(page).toHaveURL(/ansicht=liste/);
  await page.reload();
  await expect(page.getByLabel('Titel der neuen Aufgabe')).toBeVisible();
});
