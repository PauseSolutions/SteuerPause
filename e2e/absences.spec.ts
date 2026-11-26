import { expect, test } from '@playwright/test';
import { ADMIN, api, createUser, de, iso, login, mondayNextYear, PASSWORD, sessionAs } from './helpers';

test.describe.configure({ mode: 'serial' });

test('Urlaub: Mitarbeiter beantragt, Chef genehmigt, Mitarbeiter kann nicht stornieren', async ({ page, browser }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const eva = await createUser(page.request, 'Eva Urlaub');
  const monday = mondayNextYear(0);

  // Mitarbeiterin beantragt Urlaub (Mo–Fr = 5 Arbeitstage) über die Oberfläche
  const ma = await sessionAs(browser, eva.email, PASSWORD);
  await ma.page.getByRole('link', { name: 'Abwesenheiten' }).click();
  await ma.page.getByRole('button', { name: 'Neue Abwesenheit' }).first().click();
  await ma.page.getByLabel('Von', { exact: true }).fill(de(iso(monday)));
  await expect(ma.page.getByLabel('Bis', { exact: true })).not.toHaveValue(''); // Von setzt Bis automatisch – erst danach Bis ändern
  await ma.page.getByLabel('Bis', { exact: true }).fill(de(iso(monday, 4)));
  await expect(ma.page.locator('.sum-days')).toContainText('5');
  await ma.page.getByRole('button', { name: 'Urlaub beantragen' }).click();
  const row = ma.page.locator('.abs-row', { hasText: 'Urlaub' }).first();
  await expect(row.locator('.badge')).toHaveText('Offen');
  await row.getByRole('button', { name: 'Details aufklappen' }).click();
  await expect(ma.page.getByRole('button', { name: 'Stornieren' })).toHaveCount(0); // Mitarbeiter dürfen nicht stornieren

  // Chef genehmigt
  await page.getByRole('link', { name: 'Anträge' }).click();
  await page.locator('.approval', { hasText: 'Eva Urlaub' }).getByRole('button', { name: 'Genehmigen' }).click();
  await expect(page.locator('.approval', { hasText: 'Eva Urlaub' })).toHaveCount(0);

  await ma.page.reload();
  await ma.page.getByRole('link', { name: 'Abwesenheiten' }).click();
  await ma.page.getByRole('button', { name: 'Nächstes Jahr' }).click();
  await expect(ma.page.locator('.abs-row', { hasText: 'Urlaub' }).first().locator('.badge')).toHaveText('Genehmigt');
  await ma.ctx.close();
});

test('Krank während Urlaub: aus den Urlaubstagen wird Krankheit, Urlaub wird gekürzt und gutgeschrieben', async ({ page, browser }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const tom = await createUser(page.request, 'Tom Krank');
  const monday = mondayNextYear(3);
  const vac = await api(page.request, 'POST', '/absences', { userId: tom.id, type: 'vacation', startDate: iso(monday), endDate: iso(monday, 4) });
  expect(vac.json.days).toBe(5);

  // Krankmeldung Mi–Do über die Oberfläche der Mitarbeiterin
  const ma = await sessionAs(browser, tom.email, PASSWORD);
  await ma.page.getByRole('link', { name: 'Abwesenheiten' }).click();
  await ma.page.getByRole('button', { name: 'Nächstes Jahr' }).click();
  await ma.page.getByRole('button', { name: 'Neue Abwesenheit' }).first().click();
  await ma.page.locator('.type-chip', { hasText: 'Krank' }).click();
  await ma.page.getByLabel('Von', { exact: true }).fill(de(iso(monday, 2)));
  await expect(ma.page.getByLabel('Bis', { exact: true })).not.toHaveValue(''); // Von setzt Bis automatisch – erst danach Bis ändern
  await ma.page.getByLabel('Bis', { exact: true }).fill(de(iso(monday, 3)));
  await expect(ma.page.getByText(/Du hast in diesem Zeitraum Urlaub/)).toBeVisible();
  await ma.page.getByRole('button', { name: 'Krankmeldung eintragen' }).click();
  await expect(ma.page.locator('.toast')).toContainText('gutgeschrieben');
  await expect(ma.page.locator('.abs-row', { hasText: 'Krank' }).locator('.badge')).toHaveText('Krank gemeldet');

  const bal = await api(page.request, 'GET', `/absences/balance?year=${monday.getFullYear()}&userId=${tom.id}`);
  expect(bal.json.taken).toBe(3); // 5 Urlaubstage − 2 Krankheitstage
  await ma.ctx.close();
});
