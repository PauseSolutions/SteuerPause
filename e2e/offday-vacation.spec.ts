import { expect, test } from '@playwright/test';
import { ADMIN, api, createUser, login } from './helpers';
import { PASSWORD } from './helpers';

test('Nur-Freitags-Kraft mit Urlaub Mo–Do kann Donnerstag trotzdem buchen', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const f = await createUser(page.request, 'Fritz Nur-Freitag2', { weeklyHours: 8, workdays: '5', vacationWeekdays: '12345', vacationDays: 24 });
  // aktuelle Woche: Mo-Do Urlaub
  const now = new Date(); const mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const thu = new Date(mon); thu.setDate(mon.getDate() + 3);
  await api(page.request, 'POST', '/absences', { userId: f.id, type: 'vacation', startDate: iso(mon), endDate: iso(thu), halfDay: false });
  await page.context().clearCookies();
  await login(page, f.email, PASSWORD);
  await page.getByRole('link', { name: 'Zeiterfassung' }).click();
  await expect(page.locator('.fc-timegrid')).toBeVisible();
  const col = page.locator('td.fc-timegrid-col:not(.fc-timegrid-axis)').nth(3);
  const box = (await col.boundingBox())!;
  const s1 = (await page.locator('.fc-timegrid-slot-lane[data-time="09:00:00"]').boundingBox())!;
  const s2 = (await page.locator('.fc-timegrid-slot-lane[data-time="11:00:00"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, s1.y + 3); await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, s2.y + 3, { steps: 8 }); await page.mouse.up();
  await expect(page.locator('dialog[open]')).toBeVisible();
});
