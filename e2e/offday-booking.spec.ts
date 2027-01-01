import { expect, test } from '@playwright/test';
import { ADMIN, createUser, login } from './helpers';

test('Zeit an einem freien Wochentag lässt sich per Ziehen im Kalender erfassen', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const anna = await createUser(page.request, 'Fritz Nur-Freitag', { weeklyHours: 32, workdays: '5', vacationDays: 24 });
  await page.getByRole('link', { name: 'Zeiterfassung' }).click();
  await expect(page.locator('.fc-timegrid')).toBeVisible();
  await page.getByLabel('Zeiten von').selectOption({ value: anna.id });
  // Montag der angezeigten Woche = freier Tag von Anna (grau hinterlegt)
  const monday = page.locator('td.fc-timegrid-col:not(.fc-timegrid-axis)').nth(Number(process.env.COL ?? 3));
  await expect(monday.locator('.off-bg')).toBeVisible();
  const box = (await monday.boundingBox())!;
  const s1 = (await page.locator('.fc-timegrid-slot-lane[data-time="09:00:00"]').boundingBox())!;
  const s2 = (await page.locator('.fc-timegrid-slot-lane[data-time="11:00:00"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, s1.y + 3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, s2.y + 3, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('dialog[open]')).toBeVisible();
  const dlg = page.locator('dialog[open]');
  await expect(dlg).toContainText('kein Arbeitstag');
  await dlg.getByRole('combobox', { name: 'Mandant' }).click();
  await dlg.getByRole('option', { name: /Intern/ }).first().click();
  await dlg.getByRole('radio', { name: /Schulung/ }).click();
  await dlg.getByRole('button', { name: 'Speichern' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator('.fc-timegrid-event:not(.fc-bg-event)')).toHaveCount(1);
});
