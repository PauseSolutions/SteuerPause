import { expect, test } from '@playwright/test';
import { ADMIN, api, createUser, login } from './helpers';

test('Ohne Zeitbindung (Provision): Stammdaten-Schalter, Info-Symbol in Team und Kontrolle, Überstunden ausgegraut', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const pia = await createUser(page.request, 'Pia Provision');

  // Schalter in den Stammdaten
  await page.goto(`/team/${pia.id}?reiter=stammdaten`);
  await page.getByLabel(/Arbeitsvertrag ohne Zeitbindung/).check();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('ohne Zeitbindung').first()).toBeVisible();
  expect(((await api(page.request, 'GET', '/users')).json as { id: string; timeBinding: boolean }[]).find((u) => u.id === pia.id)?.timeBinding).toBe(false);

  // Teamübersicht: Etikett und ausgegraute Überstunden mit Info-Symbol
  await page.goto('/team');
  const card = page.locator('.team-card', { hasText: 'Pia Provision' });
  await expect(card.getByText('ohne Zeitbindung')).toBeVisible();
  await expect(card.getByText('Zeit diesen Monat')).toBeVisible(); // statt Überstunden: die Zeit im laufenden Monat
  await expect(card.getByText(/\d+:\d{2} h/)).toBeVisible();

  // Kontrolle: ausgegraut, nicht als „im Minus“ gezählt
  await page.goto('/kontrolle');
  const row = page.locator('tr', { hasText: 'Pia Provision' });
  await expect(row.locator('.nb-val')).toHaveCount(2);
  await expect(row.locator('.nb-icon').first()).toHaveAttribute('title', /ohne Zeitbindung/);

  // Mitarbeiterseite: Überstunden-Reiter erklärt es
  await page.goto(`/team/${pia.id}?reiter=ueberstunden`);
  await expect(page.getByText(/kein Überstundenkonto/)).toBeVisible();
});
