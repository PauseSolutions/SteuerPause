import { expect, test } from '@playwright/test';
import { ADMIN, api, createUser, de, iso, login, mondayNextYear, PASSWORD, sessionAs } from './helpers';

test('Teilzeit (Di–Fr): freie Wochentage zählen nicht als Urlaub und erscheinen als „arbeitet nicht“', async ({ page, browser }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const anna = await createUser(page.request, 'Anna Teilzeit', { weeklyHours: 32, workdays: '2345', vacationDays: 24 });
  const monday = mondayNextYear(6);

  // Chef trägt 3 Urlaubswochen (Mo–Fr ×3 = 15 Wochentage) ein: nur 12 zählen
  const preview = await api(page.request, 'GET', `/absences/preview?from=${iso(monday)}&to=${iso(monday, 18)}&halfDay=false&userId=${anna.id}`);
  expect(preview.json).toMatchObject({ days: 12, workdays: '2345', workdaysLabel: 'Di–Fr' });

  await page.reload();
  await page.getByRole('link', { name: 'Abwesenheiten' }).click();
  await page.getByLabel('Eintragen für Mitarbeiter').selectOption({ label: anna.name });
  await page.getByLabel('Von', { exact: true }).fill(de(iso(monday)));
  await page.getByLabel('Bis', { exact: true }).fill(de(iso(monday, 18)));
  await expect(page.locator('.sum-days')).toContainText('12');
  await expect(page.getByText(/freie Tage \(Montag\)/)).toBeVisible();
  await page.getByRole('button', { name: 'Eintragen' }).last().click();
  await expect(page.locator('.req', { hasText: 'Urlaub' }).first()).toContainText('12');

  // Teamkalender zeigt für Anna die Montage grau („arbeitet nicht“)
  await page.getByRole('link', { name: 'Übersicht', exact: true }).click();
  await expect(page.locator('table.cal td.off').first()).toBeVisible();

  // Anna sieht auf ihrer Übersicht den freien Tag in „Diese Woche“
  const ma = await sessionAs(browser, anna.email, PASSWORD);
  await expect(ma.page.locator('.wb.off').first()).toContainText('frei');
  await ma.ctx.close();
});

test('Mitarbeiter anlegen: Arbeitstage per Knopfleiste wählbar', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.getByRole('link', { name: 'Mitarbeiter' }).click();
  await page.getByRole('button', { name: 'Neuer Mitarbeiter' }).click();
  const chips = page.getByRole('group', { name: 'Arbeitstage' });
  await chips.getByRole('button', { name: 'Mo' }).click();
  await expect(chips.getByRole('button', { name: 'Mo' })).toHaveAttribute('aria-pressed', 'false');
  await expect(chips.getByRole('button', { name: 'Di' })).toHaveAttribute('aria-pressed', 'true');
});
