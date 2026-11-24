import { expect, test } from '@playwright/test';
import { ADMIN, login } from './helpers';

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
  await page.getByRole('navigation', { name: 'Team' }).getByRole('link', { name: 'Mitarbeiter verwalten' }).click();
  await expect(page.getByRole('button', { name: 'Neuer Mitarbeiter' })).toBeVisible();
});

test('Übersicht zeigt den Teamkalender und nicht mehr die entfernten Kacheln', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await expect(page.getByRole('heading', { name: 'Team: wer ist wann da?' })).toBeVisible();
  for (const t of ['Zu erledigen', 'Nächste Feiertage', 'Meine Anträge', 'Diese Woche']) {
    await expect(page.getByRole('heading', { name: t, exact: true })).toHaveCount(0);
  }
});
