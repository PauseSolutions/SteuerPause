import { expect, test } from '@playwright/test';
import { ADMIN, login } from './helpers';

test('Arbeitsblock mit zwei Mandanten wird geriffelt als ein Block angezeigt und lässt sich als Ganzes bearbeiten', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const api = page.request;
  const clients = (await (await api.get('/api/clients')).json()) as { items?: { id: string; kind: string; name: string }[] } | { id: string; kind: string; name: string }[];
  const list = Array.isArray(clients) ? clients : clients.items!;
  const internal = list.find((c) => c.kind === 'internal')!;
  const svcs = (await (await api.get(`/api/clients/${internal.id}/services`)).json()) as { id: string; name: string }[];
  const d = new Date(); d.setDate(d.getDate() - 22); if (d.getDay() === 0) d.setDate(d.getDate() - 2); if (d.getDay() === 6) d.setDate(d.getDate() - 1);
  const day = d.toLocaleDateString('sv-SE');
  const at = (t: string) => new Date(`${day}T${t}`).toISOString();
  const res = await api.post('/api/time/entries', { data: { startedAt: at('08:00'), endedAt: at('16:00'), breaks: [{ at: at('12:00'), minutes: 60 }], activities: [{ clientId: internal.id, serviceId: svcs[0]!.id, minutes: 180 }, { clientId: internal.id, serviceId: svcs[1]!.id, minutes: 180 }, { clientId: internal.id, serviceId: svcs[2]!.id }] } });
  expect(res.status(), await res.text()).toBe(201);
  await page.goto(`/zeit?datum=${day}`);
  const blocks = page.locator('.fc-event.multi-block');
  await expect(blocks.first()).toBeVisible();
  await expect(blocks).toHaveCount(2); // vor und nach der Pause
  await expect(blocks.first()).toContainText('Tätigkeiten');
  await page.screenshot({ path: '/tmp/claude-0/s/267176317827/scratchpad/block.png' });
  await blocks.first().click();
  await expect(page.getByText('Arbeitsblock bearbeiten')).toBeVisible();
  await expect(page.locator('dialog [aria-label="Dauer Tätigkeit 1"]')).toHaveValue('3:00');
  await page.screenshot({ path: '/tmp/claude-0/s/267176317827/scratchpad/block-dialog.png' });
  page.once('dialog', (x) => void x.accept());
  await page.getByRole('button', { name: 'Löschen' }).click();
  await expect(blocks).toHaveCount(0);
});

test('Chef bucht Zeit auf einen Mitarbeiter: Titel zeigt „für Name“, Auswahl im Dialog vorhanden', async ({ page }) => {
  await login(page, ADMIN.email, ADMIN.password);
  const api = page.request;
  const me = (await (await api.get('/api/auth/me')).json()) as { id: string; name: string };
  const cl = (await (await api.get('/api/clients')).json()) as { items?: { id: string; kind: string }[] };
  const internal = (Array.isArray(cl) ? cl : cl.items!).find((c) => c.kind === 'internal')!;
  const svc = ((await (await api.get(`/api/clients/${internal.id}/services`)).json()) as { id: string }[])[0]!;
  const d = new Date(); d.setDate(d.getDate() - 24); while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1);
  const day = d.toLocaleDateString('sv-SE');
  const res = await api.post('/api/time/entries', { data: { startedAt: new Date(`${day}T10:00`).toISOString(), endedAt: new Date(`${day}T11:00`).toISOString(), clientId: internal.id, serviceId: svc.id, aboutUserId: me.id } });
  expect(res.status(), await res.text()).toBe(201);
  await page.goto(`/zeit?datum=${day}`);
  const ev = page.locator('.fc-event', { hasText: `für ${me.name}` });
  await expect(ev.first()).toBeVisible();
  await ev.first().click();
  await expect(page.getByLabel('Betrifft Mitarbeiter 1')).toHaveValue(me.id);
});
