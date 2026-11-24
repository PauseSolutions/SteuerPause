import { expect, test } from '@playwright/test';
import { ADMIN, createUser, login } from './helpers';

test('Menü: ein Einstieg für die Administration, Mitarbeiter unter Team, keine Berichte', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const nav = page.getByRole('complementary', { name: 'Hauptmenü' });
  await expect(nav.getByRole('link', { name: 'Berichte' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Einstellungen' })).toHaveCount(1);

  // Einstellungen: vier Unterseiten
  await nav.getByRole('link', { name: 'Einstellungen' }).click();
  const sub = page.getByRole('navigation', { name: 'Einstellungen' });
  for (const name of ['Allgemein & Sperren', 'Office 365', 'Feiertage', 'Projekte']) {
    await sub.getByRole('link', { name }).click();
    await expect(sub.getByRole('link', { name })).toHaveClass(/active/);
  }

  // Team: Übersicht und Verwaltung
  await nav.getByRole('link', { name: 'Team', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Mitarbeiter verwalten' })).toHaveCount(0); // kein doppelter Reiter mehr
  await expect(page.getByRole('button', { name: 'Neuer Mitarbeiter' })).toBeVisible();
});

test('Mitarbeiter: Reiter „Stammdaten“ nach „Überstunden“, Löschen mit Rückfrage', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const u = await createUser(page.request, 'Doro Loeschen');
  await page.getByRole('link', { name: 'Team', exact: true }).click();
  await page.getByRole('link', { name: /Doro Loeschen/ }).click();
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveText(['Überblick', 'Zeiten', 'Abwesenheiten', 'Überstunden', 'Stammdaten']);
  await tabs.last().click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Doro Loeschen');
  await page.getByRole('button', { name: 'Mitarbeiter löschen' }).click();
  await page.getByRole('button', { name: 'Endgültig löschen' }).click();
  await expect(page).toHaveURL(/\/team$/);
  await expect(page.getByRole('link', { name: /Doro Loeschen/ })).toHaveCount(0);
  expect(u.id).toBeTruthy();
});

test('Übersicht zeigt den Teamkalender und nicht mehr die entfernten Kacheln', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'Team: wer ist wann da?' })).toBeVisible();
  for (const t of ['Zu erledigen', 'Nächste Feiertage', 'Meine Anträge', 'Diese Woche']) {
    await expect(page.getByRole('heading', { name: t, exact: true })).toHaveCount(0);
  }
});

test('Mitarbeiter archivieren: verschwindet aus der Liste, steht unter „Archivierte“, lässt sich wiederherstellen', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await createUser(page.request, 'Arno Archiv');
  await page.getByRole('link', { name: 'Team', exact: true }).click();
  await page.getByRole('link', { name: /Arno Archiv/ }).click();
  await page.getByRole('tab', { name: 'Stammdaten' }).click();
  await page.getByRole('button', { name: 'Archivieren' }).click();
  await expect(page).toHaveURL(/\/team$/);
  await expect(page.getByRole('link', { name: /Arno Archiv/ })).toHaveCount(0);

  await page.getByRole('link', { name: /Archivierte/ }).click();
  await expect(page.getByText('Arno Archiv')).toBeVisible();
  await page.getByRole('button', { name: 'Wiederherstellen' }).click();
  await expect(page.getByText('Keine archivierten Mitarbeiter.')).toBeVisible();
  await page.getByRole('link', { name: 'Alle Mitarbeiter' }).click();
  await expect(page.getByRole('link', { name: /Arno Archiv/ })).toBeVisible();
});
