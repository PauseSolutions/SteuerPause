import { expect, test } from '@playwright/test';
import { ADMIN, api, createUser, login, PASSWORD, sessionAs } from './helpers';

test('Aufgaben-Boards: Rechte vergeben, Board anlegen, Spalten, Karten, Verantwortliche, Filter', async ({ page, browser }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const kollegin = await createUser(page.request, 'Board Kollegin');

  // MA ohne Recht sieht den Menüpunkt nicht
  const ma = await sessionAs(browser, kollegin.email, PASSWORD);
  await expect(ma.page.getByRole('link', { name: 'Aufgaben' })).toHaveCount(0);

  // Chef vergibt das Recht auf der Seite „Rechte“
  await page.goto('/einstellungen/rechte');
  await page.getByLabel('Aufgaben-Boards für Board Kollegin').click();
  await expect(page.getByLabel('Aufgaben-Boards für Board Kollegin')).toBeChecked();
  await ma.page.reload();
  await expect(ma.page.getByRole('link', { name: 'Aufgaben' })).toBeVisible();

  // Auch ein Chef kann sich das Recht abschalten (Menüpunkt verschwindet) und wieder anschalten
  await page.getByLabel('Aufgaben-Boards für Administrator').click();
  await page.reload();
  await expect(page.getByRole('link', { name: 'Aufgaben' })).toHaveCount(0);
  await page.getByLabel('Aufgaben-Boards für Administrator').click();
  await page.reload();
  await expect(page.getByRole('link', { name: 'Aufgaben' })).toBeVisible();

  // Chef legt ein Board an
  await page.goto('/aufgaben');
  await page.getByRole('button', { name: 'Neues Board' }).click();
  await page.getByLabel('Name des neuen Boards').fill('Jahresabschluss');
  await page.getByRole('button', { name: 'Anlegen' }).click();
  await expect(page.getByRole('heading', { name: 'Jahresabschluss' })).toBeVisible();

  for (const n of ['ToDo', 'Doing', 'Done']) {
    await page.getByRole('button', { name: 'Spalte hinzufügen' }).click();
    await page.getByLabel('Name der neuen Spalte').fill(n);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: n })).toBeVisible();
  }
  const todo = page.getByRole('region', { name: 'ToDo' });
  await todo.getByRole('button', { name: 'Karte hinzufügen' }).click();
  await page.getByLabel('Titel der neuen Karte').fill('Bilanz prüfen');
  await page.keyboard.press('Enter');
  await expect(todo.getByText('Bilanz prüfen')).toBeVisible();

  // Privat: Kollegin sieht das Board nicht
  const id = page.url().split('/').pop()!;
  const hidden = await api(ma.page.request, 'GET', `/boards/${id}`);
  expect(hidden.status).toBe(404);

  // Öffentlich schalten → Kollegin darf bearbeiten
  await page.getByRole('button', { name: /Teilen/ }).click();
  await page.getByRole('radio', { name: /Öffentlich/ }).click();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Öffentlich').first()).toBeVisible();
  expect((await api(ma.page.request, 'GET', `/boards/${id}`)).status).toBe(200);

  // Karte öffnen, Kollegin verantwortlich machen
  await page.getByRole('button', { name: 'Karte öffnen: Bilanz prüfen' }).click();
  await expect(page).toHaveURL(new RegExp(`/aufgaben/${id}/[0-9a-f-]{36}$`)); // Karte hat eine eigene Adresse
  const cardUrl = page.url();
  await page.getByRole('textbox', { name: 'Beschreibung' }).fill('Wichtig: **bis Freitag**');
  await page.getByRole('button', { name: 'Fett' }).click();
  await page.getByRole('checkbox', { name: /Board Kollegin/ }).check({ force: true });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(todo.getByLabel(/Board Kollegin/)).toBeVisible();

  // Filter „Nur meine Aufgaben“ blendet die Karte aus (sie gehört der Kollegin)
  await page.getByRole('button', { name: 'Nur meine Aufgaben' }).click();
  await expect(todo.getByText('Bilanz prüfen')).toHaveCount(0);
  await page.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await expect(todo.getByText('Bilanz prüfen')).toBeVisible();

  // Die Adresse der Karte öffnet sie direkt – auch für die Kollegin (öffentliches Board)
  await ma.page.goto(cardUrl);
  await expect(ma.page.getByRole('dialog').getByLabel('Titel')).toHaveValue('Bilanz prüfen');
  await ma.page.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(ma.page).toHaveURL(new RegExp(`/aufgaben/${id}$`));

  // Listenansicht mit Sortierung
  await page.getByRole('button', { name: 'Liste' }).click();
  await expect(page.getByRole('row', { name: /Bilanz prüfen/ })).toBeVisible();
  await page.getByRole('button', { name: 'Karte', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: /Karte/ })).toHaveAttribute('aria-sort', 'ascending');
  // Neue Aufgabe in der Liste: landet „Ohne Zuordnung“ und kann einer Spalte zugewiesen werden
  await page.getByLabel('Titel der neuen Aufgabe').fill('Aus der Liste');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('row', { name: /Aus der Liste/ })).toBeVisible();
  await page.getByRole('button', { name: 'Karte öffnen: Aus der Liste' }).click();
  await page.getByRole('combobox', { name: 'Spalte' }).selectOption({ label: 'Doing' });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Doing' }).getByText('Aus der Liste')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ohne Zuordnung' })).toBeVisible();
  await expect(todo.getByText('Bilanz prüfen')).toBeVisible();

  // „Meine Aufgaben“ der Kollegin zeigt die Karte
  await ma.page.goto('/aufgaben');
  await expect(ma.page.getByRole('region', { name: 'Meine Aufgaben' }).getByText('Bilanz prüfen')).toBeVisible();
  await ma.ctx.close();
});

test('API-Schlüssel: anlegen (Klartext nur einmal), in der Liste, widerrufen', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.goto('/einstellungen/api');
  await page.getByLabel('Name des neuen Schlüssels').fill('n8n Test');
  await page.getByRole('button', { name: 'Schlüssel erstellen' }).click();
  const key = (await page.locator('.key-box code').innerText()).trim();
  expect(key).toMatch(/^spk_/);
  // der Schlüssel funktioniert als Bearer
  const res = await page.request.fetch('/api/auth/me', { headers: { authorization: `Bearer ${key}` } });
  expect(res.status()).toBe(200);
  await page.reload();
  await expect(page.locator('.key-box')).toHaveCount(0); // Klartext ist weg
  await expect(page.getByRole('row', { name: /n8n Test/ })).toContainText(key.slice(0, 12));
  await page.getByRole('row', { name: /n8n Test/ }).getByRole('button', { name: 'Widerrufen' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Widerrufen' }).click();
  await expect(page.getByRole('row', { name: /n8n Test/ })).toHaveCount(0);
  expect((await page.request.fetch('/api/auth/me', { headers: { authorization: `Bearer ${key}`, cookie: '' } })).status()).toBe(401);
});
