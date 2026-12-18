import { expect, test } from '@playwright/test';
import { ADMIN, PASSWORD, api, createUser, login, sessionAs } from './helpers';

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
  await page.goto('/einstellungen/leistungen');
  await expect(page.getByText(/^0 von \d+ übernommen/)).toBeVisible();
  await expect(page.getByText('Einkommensteuererklärung (ohne Ermittlung der Einkünfte)')).toBeVisible();
  await page.getByRole('button', { name: /^Alle \d+ offenen übernehmen/ }).click();
  await expect(page.getByText(/^(\d+) von \1 übernommen/)).toBeVisible();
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
  // Vorlage anlegen und daraus eine Rechnung beginnen
  await page.goto('/einstellungen/vorlagen');
  await page.getByRole('button', { name: 'Neue Vorlage' }).first().click();
  await page.getByRole('dialog').getByLabel('Name (z. B. BWA, Jahresabschluss)').fill('BWA mit Pauschale');
  await page.getByRole('dialog').getByRole('button', { name: 'Freie Position' }).click();
  await page.getByLabel('Bezeichnung Position 1').fill('Auslagenpauschale');
  await page.getByLabel('Einzelpreis Position 1').fill('20');
  await page.getByRole('dialog').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('BWA mit Pauschale')).toBeVisible();
  await page.goto('/rechnungen');
  await page.getByRole('button', { name: 'Neue Rechnung' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /BWA mit Pauschale/ }).click();
  await expect(page.getByLabel('Bezeichnung Position 1')).toHaveValue('Auslagenpauschale');
  await page.goto('/rechnungen');
  await page.getByRole('button', { name: 'Neue Rechnung' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Leere Rechnung/ }).click();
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
  await page.getByRole('button', { name: /Freigeben/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Freigeben' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Rechnung RE-${new Date().getFullYear()}-0001`) })).toBeVisible();
  await expect(page.locator('iframe[title="PDF-Vorschau"]')).toBeVisible();
  const pdf = await page.request.get(page.url().replace('/rechnungen/', '/api/invoicing/invoices/') + '/pdf');
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).includes(Buffer.from('factur-x.xml'))).toBe(true); // ZUGFeRD: XML ist im PDF eingebettet
  const xr = await page.request.get(page.url().replace('/rechnungen/', '/api/invoicing/invoices/') + '/xrechnung');
  expect(xr.status()).toBe(200);
  expect(await xr.text()).toContain('xrechnung_3.0');
  await expect(page.locator('.inv-status-line')).toContainText('Freigegeben');
  await page.getByRole('button', { name: 'Zahlungseingang buchen' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('.badge.pay-paid').first()).toBeVisible();
  await expect(page.locator('.inv-pay-card')).toContainText('Bezahlt am');

  // Liste zeigt die Rechnung
  await page.goto('/rechnungen');
  await expect(page.getByRole('row', { name: new RegExp(CUST) })).toContainText('Bezahlt');
});

test('Rechnungen: Freigabe-Ablauf – Mitarbeiter gibt ab, Chef gibt mit Kommentar zurück, dann frei', async ({ page, browser }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const u = await createUser(page.request, `Freigabe MA ${Date.now()}`);
  expect((await api(page.request, 'PUT', `/users/${u.id}/permissions`, { permissions: ['invoices'] })).status).toBe(200);
  const { ctx, page: ma } = await sessionAs(browser, u.email, PASSWORD);
  const cust = await api(ma.request, 'POST', '/invoicing/customers', { name: `Freigabe ${Date.now()} GmbH`, street: 'Hauptstr. 5', zip: '50667', city: 'Köln', email: 'einkauf@kunde.example' });
  expect(cust.status).toBe(201);
  const inv = await api(ma.request, 'POST', '/invoicing/invoices', { customerId: cust.json.id, issueDate: '2026-12-15', items: [{ title: 'Beratung', quantity: 1, unit: 'Std.', unitPriceCents: 10000, taxRate: 19 }] });
  expect(inv.status).toBe(201);

  // Mitarbeiter: kann abgeben, aber nicht freigeben
  await ma.goto(`/rechnungen/${inv.json.id}`);
  await expect(ma.getByRole('button', { name: /Freigeben/ })).toHaveCount(0);
  await ma.getByRole('button', { name: /Zur Freigabe abgeben/ }).click();
  await ma.getByRole('dialog').getByRole('button', { name: 'Abgeben' }).click();
  await expect(ma.locator('.inv-events')).toContainText('Zur Freigabe');

  // Chef: gibt mit Kommentar zurück
  await page.goto(`/rechnungen/${inv.json.id}`);
  await page.getByRole('button', { name: /Mit Kommentar zurückgeben/ }).click();
  await page.getByRole('dialog').getByLabel('Was ist zu ändern?').fill('Bitte Leistungszeitraum ergänzen.');
  await page.getByRole('dialog').getByRole('button', { name: 'Zurückgeben' }).click();

  // Mitarbeiter sieht den Kommentar und gibt erneut ab
  await ma.reload();
  await expect(ma.locator('.inv-events')).toContainText('Bitte Leistungszeitraum ergänzen.');
  await ma.getByRole('button', { name: /Zur Freigabe abgeben/ }).click();
  await ma.getByRole('dialog').getByRole('button', { name: 'Abgeben' }).click();

  // Chef gibt frei
  await page.reload();
  await page.getByRole('button', { name: /Freigeben/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Freigeben' }).click();
  await expect(page.getByRole('heading', { name: /Rechnung RE-/ })).toBeVisible();
  await ctx.close();
});

test('Leistungen: alle löschen (nur mit Bestätigung)', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.goto('/einstellungen/leistungen');
  await page.getByRole('button', { name: 'Alle Leistungen löschen' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Alle löschen' }).click();
  await expect(page.getByText(/^0 von \d+ übernommen/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Alle Leistungen löschen' })).toHaveCount(0);
});

test('Dokumentensicherheit und Storno: Prüfsumme, Prüfen, Zertifikat, Stornorechnung', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  // Zertifikat erzeugen
  await page.goto('/einstellungen/rechnungen');
  await page.getByRole('button', { name: 'Eigenes Zertifikat erzeugen' }).click();
  await expect(page.getByText(/Zertifikat: .*Rechnungssiegel/)).toBeVisible();
  // Rechnung per API anlegen und freigeben
  const cust = await api(page.request, 'POST', '/invoicing/customers', { name: `Storno ${Date.now()} GmbH`, street: 'Weg 2', zip: '50667', city: 'Köln', email: 'k@storno.example' });
  const inv = await api(page.request, 'POST', '/invoicing/invoices', { customerId: cust.json.id, issueDate: '2026-12-15', items: [{ title: 'Beratung', quantity: 1, unit: 'Std.', unitPriceCents: 10000, taxRate: 19 }] });
  expect((await api(page.request, 'POST', `/invoicing/invoices/${inv.json.id}/finalize`)).status).toBe(200);
  await page.goto(`/rechnungen/${inv.json.id}`);
  await expect(page.getByText('Prüfsumme (SHA-256)')).toBeVisible();
  await expect(page.getByText(/signiert mit Zertifikat/)).toBeVisible();
  await page.getByRole('button', { name: 'Dokument prüfen' }).click();
  await expect(page.getByText(/Unverändert/)).toBeVisible();
  // Stornieren → Stornorechnung
  await page.getByRole('button', { name: 'Stornieren' }).click();
  await page.getByRole('dialog').getByLabel('Grund (erscheint auf der Stornorechnung)').fill('Falscher Betrag');
  await page.getByRole('dialog').getByRole('button', { name: 'Stornorechnung erstellen' }).click();
  await expect(page.getByRole('heading', { name: /Stornorechnung RE-/ })).toBeVisible();
  await expect(page.getByText(/Stornorechnung zu/)).toBeVisible();
  await page.goto('/einstellungen/rechnungen');
  await page.getByRole('button', { name: 'Alle archivierten Dokumente prüfen' }).click();
  await expect(page.getByText(/Alle \d+ Dokumente sind unverändert/)).toBeVisible();
});
