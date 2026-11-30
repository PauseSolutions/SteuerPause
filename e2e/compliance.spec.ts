import { expect, test } from '@playwright/test';
import { ADMIN, api, createUser, login } from './helpers';

test('Auffälligkeiten: Kurzliste (5), Link zur Detailseite, nach Monaten gegliedert und filterbar', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const lea = await createUser(page.request, `Lea Lang ${Date.now()}`);
  // 8 Werktage ohne Pause (über 6 h am Stück) – über zwei Monate verteilt (per Abgleich, der die Pausenregel nicht erzwingt)
  const now = new Date();
  const days: Date[] = [];
  for (let back = 1; days.length < 8 && back < 120; back++) { const d = new Date(now); d.setDate(now.getDate() - back * (days.length < 4 ? 1 : 1) - (days.length >= 4 ? 30 : 0)); if (d.getDay() % 6) days.push(d); }
  const entries = days.map((d) => { const s = new Date(d); s.setHours(8, 0, 0, 0); const e = new Date(d); e.setHours(16, 30, 0, 0); return { externalId: `lea-${s.toISOString().slice(0, 10)}`, email: lea.email, startedAt: s.toISOString(), endedAt: e.toISOString() }; });
  const from = new Date(Math.min(...days.map((d) => d.getTime())) - 86_400_000 * 2).toISOString();
  const r = await api(page.request, 'POST', '/time/sync', { source: 'e2e', from, to: new Date().toISOString(), entries });
  expect(r.status).toBe(200);
  expect(r.json.created).toBe(8);

  await page.goto(`/team/${lea.id}`);
  const card = page.locator('.card', { hasText: 'Auffälligkeiten – Arbeitszeitgesetz' });
  await expect(card.locator('.issues li')).toHaveCount(5); // nur die ersten 5
  await card.getByRole('link', { name: /Alle \d+ Auffälligkeiten ansehen/ }).click();

  await expect(page).toHaveURL(/\/kontrolle\/auffaelligkeiten\?person=/);
  const heads = page.locator('.month-head');
  await expect.poll(() => heads.count()).toBeGreaterThanOrEqual(2); // nach Monaten gegliedert
  await expect(heads.first()).toHaveAttribute('aria-expanded', 'true');
  // Filter nach Art
  const chip = page.locator('.abs-filter button').nth(1); // erste Art nach „Alle“
  await chip.click();
  await expect(page).toHaveURL(/art=/);
  await page.reload();
  await expect(page.locator('.abs-filter button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  // Reiter „Auffälligkeiten“ in der Kontrolle
  await page.getByRole('link', { name: 'Kontrolle', exact: true }).first().click();
  await expect(page.getByRole('navigation', { name: 'Kontrolle' }).getByRole('link', { name: 'Auffälligkeiten' })).toBeVisible();
});
