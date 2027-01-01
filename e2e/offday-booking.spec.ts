import { expect, test } from '@playwright/test';
import { ADMIN, createUser, login } from './helpers';

test('Zeit an einem freien Wochentag lässt sich per Ziehen im Kalender erfassen', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const anna = await createUser(page.request, 'Anna Di-Fr', { weeklyHours: 32, workdays: '2345', vacationDays: 24 });
  await page.getByRole('link', { name: 'Zeiterfassung' }).click();
  await expect(page.locator('.fc-timegrid')).toBeVisible();
  await page.getByLabel('Zeiten von').selectOption({ value: anna.id });
  // Montag der angezeigten Woche = freier Tag von Anna (grau hinterlegt)
  const monday = page.locator('td.fc-timegrid-col:not(.fc-timegrid-axis)').nth(Number(process.env.COL ?? 0));
  if (!process.env.COL) await expect(monday.locator('.off-bg')).toBeVisible();
  const box = (await monday.boundingBox())!;
  const s1 = (await page.locator('.fc-timegrid-slot-lane[data-time="09:00:00"]').boundingBox())!;
  const s2 = (await page.locator('.fc-timegrid-slot-lane[data-time="11:00:00"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, s1.y + 3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, s2.y + 3, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await expect(page.locator('dialog[open]')).toContainText('kein Arbeitstag');
});
