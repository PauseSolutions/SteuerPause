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
  for (const name of ['Allgemein & Sperren', 'Office 365', 'Feiertage', 'Mandanten']) {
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

test('Einstellungen → Benachrichtigungen: zwei Schalter, Passwort-vergessen fest eingeschaltet', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.getByRole('complementary', { name: 'Hauptmenü' }).getByRole('link', { name: 'Einstellungen' }).click();
  await page.getByRole('navigation', { name: 'Einstellungen' }).getByRole('link', { name: 'Benachrichtigungen' }).click();
  const newReq = page.getByLabel(/Neuer Antrag geht an die Teamleitung/);
  await expect(newReq).toBeChecked();
  await newReq.uncheck();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Alles gespeichert')).toBeVisible();
  await newReq.check();
  await page.getByRole('button', { name: 'Speichern' }).click();
  const reset = page.getByLabel(/Passwort vergessen/);
  await expect(reset).toBeChecked();
  await expect(reset).toBeDisabled();
});

test('Passwort vergessen: Link auf der Anmeldeseite, neutrale Antwort', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Passwort vergessen?' }).click();
  await expect(page.getByRole('heading', { name: 'Passwort vergessen?' })).toBeVisible(); // erst warten, bis die neue Seite da ist
  await page.getByLabel('E-Mail').fill('niemand@example.com');
  await page.getByRole('button', { name: 'Link anfordern' }).click();
  await expect(page.getByText(/Wenn es ein Konto mit dieser Adresse gibt/)).toBeVisible();
});

test('Feiertage: 24.12. und 31.12. als halbe Tage eintragen', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.goto('/einstellungen/feiertage');
  const quick = page.getByRole('button', { name: /als halbe Tage eintragen/ });
  await expect(quick).toBeVisible();
  await quick.click();
  await expect(page.getByText('betrieblich · halber Tag').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /als halbe Tage eintragen/ })).toHaveCount(0);
});

test('Freelancer: alle Arbeitstage abwählen → in der Übersicht „nicht verfügbar“', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await page.getByRole('link', { name: 'Team', exact: true }).click();
  await page.getByRole('button', { name: 'Neuer Mitarbeiter' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Frieda Freelance');
  await page.getByLabel('E-Mail', { exact: true }).fill(`frieda-${Date.now()}@example.com`);
  await page.getByLabel(/^Passwort/).fill('passwort-12345');
  const chips = page.getByRole('group', { name: 'Arbeitstage' });
  for (const d of ['Mo', 'Di', 'Mi', 'Do', 'Fr']) await chips.getByRole('button', { name: d }).click();
  await expect(chips.getByRole('button', { name: 'Mo' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('link', { name: /Frieda Freelance/ })).toBeVisible();

  await page.getByRole('link', { name: 'Übersicht', exact: true }).click();
  const row = page.locator('table.cal tbody tr', { hasText: 'Frieda Freelance' });
  await expect(row.getByText('nicht verfügbar')).toBeVisible();
  await expect(row.locator('td.off').first()).toBeVisible();
});

test('Übersicht: Reihenfolge der Kollegen ändern, bleibt nach dem Neuladen erhalten', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await createUser(page.request, 'Zora Zuletzt');
  await createUser(page.request, 'Anton Anfang');
  await page.goto('/start');
  const names = () => page.locator('table.cal tbody th.who').allInnerTexts();
  await expect.poll(async () => (await names()).length).toBeGreaterThan(2);
  const before = (await names()).map((n) => n.replace(/\s+/g, ' ').trim());
  const first = before[0]!;
  await page.getByRole('button', { name: 'Ansicht anpassen' }).click();
  await page.getByRole('button', { name: new RegExp(`${first.split(' ')[0]}.* nach unten`) }).first().click();
  await expect.poll(async () => (await names())[1]).toContain(first.split(' ')[0]!);
  await page.reload();
  await expect.poll(async () => (await names())[1]).toContain(first.split(' ')[0]!);
  // zurück zu alphabetisch
  await page.getByRole('button', { name: 'Ansicht anpassen' }).click();
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect.poll(async () => (await names())[0]).toContain(first.split(' ')[0]!);
});

test('Vertragsende in den Stammdaten setzen → Team zeigt „Vertrag endet“', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await createUser(page.request, 'Ende Gelaende');
  await page.getByRole('link', { name: 'Team', exact: true }).click();
  await page.getByRole('link', { name: /Ende Gelaende/ }).click();
  await page.getByRole('tab', { name: 'Stammdaten' }).click();
  const end = new Date(new Date().getFullYear() + 1, 5, 30);
  await page.getByLabel('Vertragsende', { exact: true }).fill(`30.06.${end.getFullYear()}`);
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText(`Vertrag endet am`)).toBeVisible();
  await page.getByRole('link', { name: 'Alle Mitarbeiter' }).click();
  await expect(page.getByRole('link', { name: /Ende Gelaende/ }).getByText(/Vertrag endet 30\.06\./)).toBeVisible();
});

test('Übersicht: Kollegen im Teamkalender abwählen, nach „Fertig“ nur noch die gewählten', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  await createUser(page.request, 'Hanna Hidden');
  await page.goto('/start');
  const rowOf = (name: string) => page.locator('table.cal tbody tr', { hasText: name });
  await expect(rowOf('Hanna Hidden')).toBeVisible();
  await page.getByRole('button', { name: 'Ansicht anpassen' }).click();
  await page.getByLabel('Hanna Hidden im Kalender anzeigen').uncheck();
  await expect(rowOf('Hanna Hidden')).toBeVisible(); // beim Anpassen noch sichtbar (abgedunkelt)
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(rowOf('Hanna Hidden')).toHaveCount(0);
  await expect(page.getByText(/ausgeblendet/)).toBeVisible();
  await page.reload();
  await expect(rowOf('Hanna Hidden')).toHaveCount(0); // bleibt gespeichert
  // zurücksetzen
  await page.getByRole('button', { name: 'Ansicht anpassen' }).click();
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(rowOf('Hanna Hidden')).toBeVisible();
});

test('Stammdaten: Urlaub kann auf andere Wochentage gerechnet werden als gearbeitet wird', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const u = await createUser(page.request, 'Walter Zweitage', { weeklyHours: 16, workdays: '24' });
  await page.goto(`/team/${u.id}`);
  await page.getByRole('tab', { name: 'Stammdaten' }).click();
  await page.getByLabel('Urlaub zählt auf', { exact: true }).selectOption('custom');
  const vac = page.getByRole('group', { name: 'Urlaubs-Wochentage' });
  await expect(vac.getByRole('button', { name: 'Mo' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/Wochenstunden ÷ 5 \(= 3,2 Std\.\)/)).toBeVisible();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('tab', { name: 'Überblick' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Urlaub zählt auf')).toBeVisible();
});
