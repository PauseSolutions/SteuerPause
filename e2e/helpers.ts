import { expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';

export const ADMIN = { email: 'admin@example.com', password: 'admin-change-me-now' };
export const PASSWORD = 'passwort-12345';

export async function login(page: Page, email: string, password: string) {
  await page.goto('/');
  await page.fill('input[name=email]', email);
  await page.fill('input[name=password]', password);
  await page.click('button.primary');
  await expect(page.locator('.sidebar')).toBeVisible();
}

/** Neue, unabhängige Browser-Sitzung als angemeldeter Benutzer */
export async function sessionAs(browser: Browser, email: string, password: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, email, password);
  return { ctx, page };
}

/** API-Aufruf mit der Sitzung (Cookie) der Seite */
export async function api(req: APIRequestContext, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, data?: unknown) {
  const res = await req.fetch(`/api${url}`, { method, data });
  return { status: res.status(), json: await res.json().catch(() => null) };
}

/** Legt einen Mitarbeiter über die API an (als angemeldeter Chef) */
export async function createUser(req: APIRequestContext, name: string, extra: Record<string, unknown> = {}) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}@e2e.test`;
  const r = await api(req, 'POST', '/users', { email, name, role: 'ma', state: null, employmentStart: '2026-01-05', weeklyHours: 40, password: PASSWORD, vacationDays: 30, ...extra });
  expect(r.status).toBe(201);
  // Urlaubsanspruch auch für das kommende Jahr (die Tests buchen dort)
  await api(req, 'PUT', `/users/${r.json.id}/entitlements/${new Date().getFullYear() + 1}`, { days: (extra.vacationDays as number | undefined) ?? 30 });
  return { id: r.json.id as string, email, name };
}

/** Ein Montag im Januar–März des kommenden Jahres (vor Ostern, keine Feiertage; unabhängig vom heutigen Datum und von Sperren) */
export function mondayNextYear(weekOffset = 0): Date {
  const d = new Date(new Date().getFullYear() + 1, 0, 11); // ab 11. Januar
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7) + weekOffset * 7);
  return d;
}
export const iso = (d: Date, plusDays = 0) => { const x = new Date(d); x.setDate(x.getDate() + plusDays); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
export const de = (isoDate: string) => isoDate.split('-').reverse().join('.');
