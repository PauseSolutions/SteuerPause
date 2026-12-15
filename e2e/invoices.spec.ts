import { expect, test } from '@playwright/test';
import { ADMIN, login } from './helpers';

const CUST = `Müller ${Date.now()} GmbH`;
test('Rechnungen: Firmendaten, Standard-Leistungen, Kunde, StBVV-Gebühr, Abschließen mit Nummer, PDF, bezahlt', async ({ page }) => {
  const csp: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text()); });
  await login(page, ADMIN.email, ADMIN.password);
  await expect(page.getByRole('link', { name: 'Rechnungen', exact: true })).toBeVisible(); // Chef hat das Recht standardmäßig

  // Einstellungen: Firmendaten + Design (Vorschau lädt)
  await page.goto('/einstellungen/rechnungen');
  // Ohne Pflichtangaben keine neue Rechnung
  await page.goto('/rechnungen');
  await expect(page.getByRole('button', { name: 'Neue Rechnung' })).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('Es fehlen');
  await page.goto('/einstellungen/rechnungen');
  await page.getByLabel('Firmenname', { exact: true }).fill('Steuer-Pause E2E GmbH');
  await page.getByLabel('Straße und Hausnummer', { exact: true }).fill('Weg 1');
  await page.getByLabel('PLZ', { exact: true }).fill('10115');
  await page.getByLabel('Ort', { exact: true }).fill('Berlin');
  await page.getByLabel('USt-IdNr.', { exact: true }).fill('DE123456789');
  await page.getByLabel('Ansprechperson (für die E-Rechnung)').fill('Anna Beispiel');
  await page.getByLabel('E-Mail', { exact: true }).fill('rechnung@steuer-pause.example');
  await page.getByLabel('Telefon', { exact: true }).fill('030 123456');
  await page.getByLabel('IBAN', { exact: true }).fill('DE02120300000000202051');
  await expect(page.locator('iframe[title="Rechnungsvorschau"]')).toBeVisible();
  await page.waitForTimeout(500);
  expect(csp, 'Vorschau darf nicht von der CSP blockiert werden').toEqual([]);
  await expect(page.getByText('Gebührenverordnung (StBVV)')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Auf Änderungen prüfen' })).toBeVisible();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('.toasts')).toContainText('gespeichert');

  // Leistungen: Standard-Katalog übernehmen
  await page.goto('/rechnungen/leistungen');
  await page.getByRole('button', { name: /Standard-Leistungen/ }).first().click();
  await expect(page.getByText('Einkommensteuererklärung (ohne Ermittlung der Einkünfte)')).toBeVisible();
  await page.getByRole('button', { name: /^Alle \d+ übernehmen/ }).click();
  await expect(page.getByText('§ 24 Abs. 1 Nr. 1 StBVV').first()).toBeVisible();

  // Kunde anlegen
  await page.goto('/rechnungen/kunden');
  await page.getByRole('button', { name: 'Neuer Kunde' }).click();
  await page.getByLabel('Name / Firma').fill(CUST);
  await page.getByLabel('Straße und Hausnummer').fill('Hauptstraße 5');
  await page.getByLabel('E-Mail', { exact: true }).fill('einkauf@mueller.example');
  await page.getByLabel('PLZ', { exact: true }).fill('50667');
  await page.getByLabel('Ort', { exact: true }).fill('Köln');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('cell', { name: new RegExp(CUST) }).first()).toBeVisible();

  // Rechnung schreiben
  await page.goto('/rechnungen');
  await page.getByRole('button', { name: 'Neue Rechnung' }).click();
  await page.locator('.inv-form select').first().selectOption({ label: `${CUST} (Köln)` });
  await page.getByRole('button', { name: /Leistung aus Katalog/ }).click();
  await page.getByLabel('Leistung suchen').fill('Einkommensteuererklärung');
  await page.getByRole('button', { name: /Einkommensteuererklärung \(ohne Ermittlung/ }).click();
  await page.getByLabel('Gegenstandswert Position 1').fill('50000');
  await page.getByLabel('Zehntelsatz Position 1').selectOption('3');
  await expect(page.locator('.inv-item').first().locator('.calc-out strong').first()).toHaveText(/391,20/); // 3/10 von 1.304 €
  await page.getByRole('button', { name: 'Freie Position' }).click();
  await page.getByLabel('Bezeichnung Position 2').fill('Beratung');
  await page.getByLabel('Einzelpreis Position 2').fill('150');
  await page.getByLabel('Gesamtrabatt', { exact: true }).fill('10');
  await expect(page.locator('.inv-totals .grand')).toContainText('579,63'); // (391,20 + 150) − 10 % + 19 % USt.
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.locator('.toasts')).toContainText('Entwurf gespeichert');

  // Abschließen → Nummer, danach Vorschau-PDF und bezahlt
  await page.getByRole('button', { name: /Abschließen/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Abschließen' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Rechnung RE-${new Date().getFullYear()}-0001`) })).toBeVisible();
  await expect(page.locator('iframe[title="PDF-Vorschau"]')).toBeVisible();
  const pdf = await page.request.get(page.url().replace('/rechnungen/', '/api/invoicing/invoices/') + '/pdf');
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).includes(Buffer.from('factur-x.xml'))).toBe(true); // ZUGFeRD: XML ist im PDF eingebettet
  const xr = await page.request.get(page.url().replace('/rechnungen/', '/api/invoicing/invoices/') + '/xrechnung');
  expect(xr.status()).toBe(200);
  expect(await xr.text()).toContain('xrechnung_3.0');
  await page.getByRole('button', { name: 'Als bezahlt markieren' }).click();
  await expect(page.locator('.badge.inv-paid').first()).toBeVisible();

  // Liste zeigt die Rechnung
  await page.goto('/rechnungen');
  await expect(page.getByRole('row', { name: new RegExp(CUST) })).toContainText('Bezahlt');
});
