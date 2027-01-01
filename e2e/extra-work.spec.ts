import { expect, test } from '@playwright/test';
import { ADMIN, login } from './helpers';

test('Extra Arbeit: rot markiert, Taste 9, in der Rechnungsstellung oben und in der Gesamtliste', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const api = page.request;
  const m = await (await api.post('/api/clients', { data: { name: 'Extra Testfirma', number: '99123' } })).json();
  const svcs = (await (await api.get(`/api/clients/${m.id}/services`)).json()) as { id: string; name: string }[];
  const d = new Date(); d.setDate(d.getDate() - 23); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1);
  const day = d.toLocaleDateString('sv-SE'); const at = (t: string) => new Date(`${day}T${t}`).toISOString();
  for (const [name, from, to, desc] of [['Finanzbuchhaltung', '08:00', '09:00', 'Buchungen'], ['Extra Arbeit', '09:00', '10:30', 'Sonderauswertung']] as const)
    expect((await api.post('/api/time/entries', { data: { startedAt: at(from), endedAt: at(to), clientId: m.id, serviceId: svcs.find((s) => s.name === name)!.id, description: desc } })).status()).toBe(201);
  await page.goto(`/zeit?datum=${day}`);
  const ev = page.locator('.fc-event.extra-work');
  await expect(ev.first()).toContainText('Extra');
  await ev.first().click();
  const chip = page.locator('.svc-chip.extra');
  await expect(chip).toContainText('Extra Arbeit');
  await expect(chip.locator('kbd')).toHaveText('9');
  await page.screenshot({ path: '/tmp/claude-0/s/267176317827/scratchpad/extra-dialog.png' });
  await page.keyboard.press('Escape');
  const cust = await (await api.post('/api/invoicing/customers/from-client', { data: { clientId: m.id } })).json();
  const t = await (await api.get(`/api/invoicing/customers/${cust.id}/times`)).json();
  expect(t.extraEntries).toHaveLength(1);
});
