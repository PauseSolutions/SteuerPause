import { expect, test } from '@playwright/test';
import { ADMIN, api, login } from './helpers';

/** Monat im eigenen Monatsfeld wählen: Jahr mit Pfeilen, dann Monat */
async function pickMonth(page: import('@playwright/test').Page, label: string, year: number, month: number) {
  await page.getByRole('button', { name: label, exact: true }).click();
  const pop = page.getByRole('dialog', { name: `${label} auswählen` });
  const cur = Number(await pop.locator('.mfield-year strong').innerText());
  for (let i = cur; i < year; i++) await pop.getByLabel('Nächstes Jahr').click();
  for (let i = cur; i > year; i--) await pop.getByLabel('Vorheriges Jahr').click();
  await pop.locator('.mfield-grid button').nth(month - 1).click();
}

test('Leistung je Monat anlegen; in der Rechnung „4/27 bis 6/27“ = 3 Monate', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await api(page.request, 'PUT', '/invoicing/settings', { company: { name: 'E2E GmbH', street: 'Weg 1', zip: '10115', city: 'Berlin', vatId: 'DE123456789', contactName: 'Anna', email: 'r@e2e.example', phone: '030 1' }, bank: { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' } });
  await api(page.request, 'POST', '/invoicing/customers', { name: 'Zeitraum E2E GmbH', street: 'Weg 2', zip: '50667', city: 'Köln' });

  await page.goto('/einstellungen/leistungen');
  await page.getByRole('button', { name: /Neue Leistung/ }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Bezeichnung', { exact: true }).fill('Finanzbuchführung E2E');
  await dlg.getByLabel('Zeitraum der Leistung').selectOption('monthly');
  await expect(dlg.getByText(/Anzahl der Monate/)).toBeVisible();
  await dlg.getByLabel('Betrag (netto, €)').fill('100');
  await dlg.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('100,00 € je Monat')).toBeVisible();

  await page.goto('/rechnungen');
  await page.getByRole('button', { name: 'Neue Rechnung' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Leere Rechnung/ }).click();
  const sel = page.locator('.inv-form select').first();
  const opt = await sel.locator('option', { hasText: 'Zeitraum E2E GmbH' }).getAttribute('value');
  await sel.selectOption(opt!);
  await page.getByRole('button', { name: /Leistung aus Katalog/ }).click();
  await page.getByLabel('Leistung suchen').fill('Finanzbuchführung E2E');
  await page.getByRole('button', { name: /Finanzbuchführung E2E/ }).click();
  await pickMonth(page, 'Zeitraum von Position 1', 2027, 4);
  await pickMonth(page, 'Zeitraum bis Position 1', 2027, 6);
  await expect(page.getByText('Zeitraum 04/2027 – 06/2027 (3 Monate)')).toBeVisible();
  await expect(page.locator('.inv-item').first().locator('.calc-out strong').first()).toHaveText(/300,00/);
  await pickMonth(page, 'Zeitraum bis Position 1', 2027, 3);
  await expect(page.getByRole('alert').filter({ hasText: 'muss gleich oder nach' })).toBeVisible();
  await pickMonth(page, 'Zeitraum bis Position 1', 2027, 4);
  await expect(page.getByText('Monat 04/2027')).toBeVisible();
  await page.screenshot({ path: '/tmp/claude-0/s/267176317827/scratchpad/period.png' });
});
