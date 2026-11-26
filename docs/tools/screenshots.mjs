/**
 * Erzeugt alle Dokumentations-Screenshots (docs/screenshots/**) aus einer frischen Demo-Instanz.
 *
 *   npm run build            # Voraussetzung: Server + Web gebaut
 *   CHROMIUM_PATH=/pfad/zu/chromium node docs/tools/screenshots.mjs
 *   ONLY=15-,35- node …   # nur einzelne Aufnahmen (Teil des Dateinamens) neu erzeugen
 *
 * - docs/screenshots/ios/   iPhone-Größe (390 × 844 pt, 2×) – Vorlage für die iOS-App
 * - docs/screenshots/       Desktop (1440 px)
 * Die Demo-Daten (Team, Zeiten, Abwesenheiten, Boards …) werden über die API angelegt; es werden keine echten Daten benötigt.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', 'screenshots');
const PORT = 4180;
const BASE = `http://localhost:${PORT}`;
const ADMIN = { email: 'admin@example.com', password: 'admin-change-me-now' };
const PW = 'passwort-12345';

/* ------------------------------------------------------------------ Server */
const dataDir = mkdtempSync(join(tmpdir(), 'sp-shots-'));
const env = { ...process.env, PGLITE_DIR: dataDir, PORT: String(PORT), LOGIN_RATE_MAX: '100000', NODE_ENV: 'development' };
await new Promise((res, rej) => { const p = spawn('node', ['server/dist/seed.js'], { cwd: ROOT, env, stdio: 'ignore' }); p.on('exit', (c) => (c === 0 ? res() : rej(new Error('seed fehlgeschlagen')))); });
const server = spawn('node', ['server/dist/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* warten */ } await new Promise((r) => setTimeout(r, 500)); }

/* ------------------------------------------------------------------ API */
const tokens = new Map();
async function token(email, password = PW) {
  if (tokens.has(email)) return tokens.get(email);
  const r = await fetch(`${BASE}/api/auth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, deviceName: 'Screenshots' }) });
  const j = await r.json(); if (!r.ok) throw new Error(`Login ${email}: ${JSON.stringify(j)}`);
  tokens.set(email, j.token); return j.token;
}
async function api(as, method, path, body) {
  const t = await token(as.email, as.password ?? PW);
  const r = await fetch(`${BASE}/api${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const chef = ADMIN;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const at = (d, h, m = 0) => { const x = new Date(d); x.setHours(h, m, 0, 0); return x.toISOString(); };
const today = new Date();
const monday = addDays(today, -((today.getDay() + 6) % 7));
const nextMonday = (w) => addDays(monday, 7 * w);

/* ------------------------------------------------------------------ Demo-Daten */
const me = await api(chef, 'GET', '/auth/me');
await api(chef, 'PATCH', `/users/${me.id}`, { name: 'Lennart Pause' });
const mk = (name, extra = {}) => api(chef, 'POST', '/users', { email: `${name.split(' ')[0].toLowerCase()}@demo.test`, name, role: 'ma', state: null, employmentStart: '2025-01-06', weeklyHours: 40, password: PW, vacationDays: 30, ...extra });
const anna = await mk('Anna Becker');
const ben = await mk('Ben Schneider');
const clara = await mk('Clara Neumann', { weeklyHours: 24, workdays: '2345', vacationDays: 24 });
await mk('David Koch');
const U = { david: { email: 'david@demo.test' }, anna: { email: 'anna@demo.test' }, ben: { email: 'ben@demo.test' }, clara: { email: 'clara@demo.test' } };
await api(chef, 'PUT', `/users/${me.id}/entitlements/${today.getFullYear()}`, { days: 30 }).catch(() => {});

const pr = {};
for (const n of ['Buchhaltung', 'Jahresabschluss', 'Lohn & Gehalt', 'Mandantengespräche']) pr[n] = (await api(chef, 'POST', '/projects', { name: n })).id;
const prIds = Object.values(pr);

/* Zeiten der letzten zwei Wochen (Mo–Fr, mit Mittagspause als Lücke; Chef/Anna/Ben; Clara Di–Fr) */
async function work(as, skipDays = []) {
  for (let back = 14; back >= 0; back--) {
    const d = addDays(today, -back); const wd = d.getDay();
    if (wd === 0 || wd === 6 || skipDays.includes(iso(d))) continue;
    if (as === U.clara && wd === 1) continue;
    if (back === 0 && today.getHours() < 14) continue; // heute nur, wenn der Tag schon fortgeschritten ist
    const pj = prIds[(back + wd) % prIds.length];
    const s1 = 8 + (wd % 2), e1 = 12, s2 = 12, e2 = 16 + (wd % 3 === 0 ? 1 : 0);
    await api(as, 'POST', '/time/entries', { startedAt: at(d, s1, 0), endedAt: at(d, e1, 30), projectId: pj, description: ['Monatsabschluss vorbereiten', 'Belege kontrollieren', 'Umsatzsteuer-Voranmeldung', 'Lohnabrechnung', 'Mandantentermin'][(back + wd) % 5] });
    await api(as, 'POST', '/time/entries', { startedAt: at(d, 13, 15), endedAt: at(d, e2 + 1, 0), projectId: pj });
  }
}
const sickDays = [iso(addDays(monday, -4)), iso(addDays(monday, -3))];
await work(chef); await work(U.anna); await work(U.ben, sickDays); await work(U.clara);

/* Abwesenheiten */
const vac = await api(U.anna, 'POST', '/absences', { type: 'vacation', startDate: iso(nextMonday(2)), endDate: iso(addDays(nextMonday(2), 4)), note: 'Familienurlaub' });
await api(chef, 'POST', `/absences/${vac.id}/decision`, { approve: true });
await api(U.ben, 'POST', '/absences', { type: 'vacation', startDate: iso(nextMonday(3)), endDate: iso(addDays(nextMonday(3), 3)), note: 'Verlängertes Wochenende' });
await api(U.clara, 'POST', '/absences', { type: 'vacation', startDate: iso(addDays(nextMonday(1), 1)), endDate: iso(addDays(nextMonday(1), 1)), halfDay: true }).catch(() => {});
await api(chef, 'POST', '/absences', { userId: ben.id, type: 'sick', startDate: sickDays[0], endDate: iso(addDays(monday, -1)) }).catch((e) => console.warn('Krank:', e.message));
await api(chef, 'POST', '/holidays/company', { date: `${today.getFullYear()}-12-24`, name: 'Heiligabend', half: true }).catch(() => {});
await api(chef, 'POST', '/holidays/company', { date: `${today.getFullYear()}-12-31`, name: 'Silvester', half: true }).catch(() => {});

/* Boards */
await api(chef, 'PUT', `/users/${anna.id}/permissions`, { permissions: ['boards'] });
await api(chef, 'PUT', `/users/${clara.id}/permissions`, { permissions: ['boards'] });
await api(chef, 'PUT', `/users/${ben.id}/permissions`, { permissions: ['boards'] });
const board = await api(chef, 'POST', '/boards', { name: 'Jahresabschluss 2026', description: 'Alles rund um Bilanz, Steuererklärung und Mandanten', visibility: 'public' });
let bd = await api(chef, 'GET', `/boards/${board.id}`);
const col = Object.fromEntries(bd.columns.map((c) => [c.name, c.id]));
const review = (await api(chef, 'POST', `/boards/${board.id}/columns`, { name: 'Prüfung' })).id;
const card = (c, title, extra = {}) => api(chef, 'POST', `/boards/${board.id}/cards`, { columnId: c, title, ...extra }); // c = null: „Ohne Zuordnung“
const dueIn = (n) => iso(addDays(today, n));
const first = await card(col['To do'], 'Bilanz 2025 Müller GmbH prüfen', { dueDate: dueIn(-2), color: 'red', assigneeIds: [anna.id, me.id], description: '<h2>Vorgehen</h2><p>Saldenliste mit <strong>Vorjahr</strong> abgleichen und Auffälligkeiten markieren.</p><ul><li>Kontenabstimmung Bank</li><li>Rückstellungen prüfen</li><li>Anlagenspiegel</li></ul>' });
await card(col['To do'], 'Mandanten über Fristen informieren', { dueDate: dueIn(3), color: 'amber', assigneeIds: [ben.id] });
await card(col['To do'], 'Belegordner Schmitt sortieren', { assigneeIds: [clara.id] });
await card(null, 'Rückruf Mandant Schulz', { dueDate: dueIn(2), assigneeIds: [ben.id] });
await card(null, 'Kanzlei-Newsletter planen');
await card(col['In Arbeit'], 'Steuererklärung Familie Weber', { dueDate: dueIn(10), color: 'blue', assigneeIds: [anna.id], description: '<p>Unterlagen sind vollständig, <em>Belege für Handwerkerleistungen</em> fehlen noch.</p>' });
await card(col['In Arbeit'], 'Lohnabrechnung Dezember vorbereiten', { dueDate: dueIn(6), assigneeIds: [me.id, ben.id, clara.id] });
await card(review, 'Umsatzsteuer-Voranmeldung Q4', { dueDate: dueIn(1), color: 'violet', assigneeIds: [me.id] });
const done = await card(col['Erledigt'], 'Jahresabschluss Bäckerei Krause', { color: 'green', assigneeIds: [anna.id] });
await api(chef, 'PATCH', `/boards/${board.id}/cards/${done.id}`, { done: true });
const priv = await api(chef, 'POST', '/boards', { name: 'Ideen für die Kanzlei', description: 'Privates Board – nur ich' });
const pcols = (await api(chef, 'GET', `/boards/${priv.id}`)).columns;
await api(chef, 'POST', `/boards/${priv.id}/cards`, { columnId: pcols[0].id, title: 'Digitale Belegablage einführen', color: 'blue' });
await api(chef, 'PUT', `/boards/${priv.id}/members`, { userIds: [anna.id] });

/* ------------------------------------------------------------------ Aufnahmen */
const CHROMIUM = process.env.CHROMIUM_PATH;
const browser = await chromium.launch({ executablePath: CHROMIUM || undefined });
const targets = [
  { name: 'ios', dir: join(OUT, 'ios'), opts: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
  { name: 'web', dir: OUT, opts: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
];
const failed = [];

async function login(page, who) {
  await page.goto(`${BASE}/`);
  await page.fill('input[name=email]', who.email);
  await page.fill('input[name=password]', who.password ?? PW);
  await page.click('button.primary');
  await page.locator('.sidebar').waitFor({ state: 'attached' });
}
const settle = (page, ms = 700) => page.waitForTimeout(ms);

/** Screenshot: bei langen Seiten Fenster auf die Seitenhöhe vergrößern (max. 2600), bei der Zeiterfassung nur das Fenster */
async function snap(page, target, file, { full = true } = {}) {
  await settle(page);
  if (full && target.name === 'ios') {
    const h = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
    await page.setViewportSize({ width: 390, height: Math.min(2600, Math.max(844, h)) });
    await settle(page, 300);
  }
  mkdirSync(target.dir, { recursive: true });
  await page.screenshot({ path: join(target.dir, file) });
  await page.setViewportSize(target.opts.viewport);
}

async function run(target) {
  const guard = async (file, fn) => { if (process.env.ONLY && !process.env.ONLY.split(',').some((o) => file.includes(o))) return; try { await fn(); } catch (e) { failed.push(`${target.name}/${file}: ${String(e.message).split('\n')[0]}`); } };
  const ctx = await browser.newContext({ ...target.opts, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  const page = await ctx.newPage();
  const go = async (path) => { await page.goto(`${BASE}${path}`); await settle(page, 500); };

  /* Anmeldung (Web) */
  await guard('01-anmeldung.png', async () => { await go('/'); await snap(page, target, '01-anmeldung.png', { full: false }); });

  await login(page, chef);
  await guard('10-chef-uebersicht.png', async () => { await go('/start'); await snap(page, target, '10-chef-uebersicht.png'); });
  if (target.name === 'ios') await guard('11-menue.png', async () => { await go('/start'); await page.getByRole('button', { name: 'Menü öffnen' }).click(); await snap(page, target, '11-menue.png', { full: false }); await page.keyboard.press('Escape'); });

  /* Zeiterfassung */
  await guard('12-zeiterfassung.png', async () => { await go('/zeit'); await snap(page, target, '12-zeiterfassung.png', { full: false }); });
  if (target.name === 'ios') {
    await guard('12b-zeiterfassung-woche.png', async () => { await go('/zeit'); await page.getByRole('button', { name: 'Woche', exact: true }).click(); await snap(page, target, '12b-zeiterfassung-woche.png', { full: false }); });
  }
  await guard('12c-zeiterfassung-liste.png', async () => { await go('/zeit'); await page.getByRole('button', { name: 'Liste', exact: true }).click(); await snap(page, target, '12c-zeiterfassung-liste.png', { full: false }); });
  await guard('13-zeit-dialog-neu.png', async () => { await go('/zeit'); await page.getByRole('button', { name: /Erfassen/ }).click(); await snap(page, target, '13-zeit-dialog-neu.png', { full: false }); await page.keyboard.press('Escape'); });
  await guard('13b-zeit-dialog-ohne-pause.png', async () => {
    await go('/zeit'); await page.getByRole('button', { name: /Erfassen/ }).click();
    await page.getByLabel('Beginn', { exact: true }).fill('08:00'); await page.getByLabel('Ende', { exact: true }).fill('15:00'); await page.getByLabel('Ende', { exact: true }).blur();
    await snap(page, target, '13b-zeit-dialog-ohne-pause.png', { full: false }); await page.keyboard.press('Escape');
  });
  await guard('13c-zeit-dialog-bearbeiten.png', async () => {
    await go('/zeit'); await page.getByRole('button', { name: 'Tag', exact: true }).click(); await page.getByRole('button', { name: 'Zurück' }).click(); await settle(page, 400);
    const ev = page.locator('.fc-event').first(); await ev.click({ force: true });
    await snap(page, target, '13c-zeit-dialog-bearbeiten.png', { full: false }); await page.keyboard.press('Escape');
  });

  /* Abwesenheiten, Anträge */
  await guard('14-abwesenheiten.png', async () => { await go(`/abwesenheiten?for=${anna.id}`); await snap(page, target, '14-abwesenheiten.png'); });
  await guard('14b-abwesenheit-details.png', async () => { await go(`/abwesenheiten?for=${anna.id}`); await page.locator('.row-toggle').first().click(); await snap(page, target, '14b-abwesenheit-details.png'); });
  await guard('14c-abwesenheit-neu.png', async () => { await go('/abwesenheiten'); await page.getByRole('button', { name: 'Neue Abwesenheit' }).first().click(); await snap(page, target, '14c-abwesenheit-neu.png', { full: false }); await page.keyboard.press('Escape'); });
  await guard('15-abwesenheit-krank.png', async () => { await go('/abwesenheiten'); await page.getByRole('button', { name: 'Neue Abwesenheit' }).first().click(); await page.getByRole('radio', { name: /Krank/ }).click(); await snap(page, target, '15-abwesenheit-krank.png', { full: false }); await page.keyboard.press('Escape'); });
  await guard('16-antraege.png', async () => { await go('/genehmigungen'); await snap(page, target, '16-antraege.png'); });

  /* Team */
  await guard('17-team.png', async () => { await go('/team'); await snap(page, target, '17-team.png'); });
  const uid = anna.id;
  for (const [file, tab] of [['18-mitarbeiter-ueberblick.png', 'Überblick'], ['19-mitarbeiter-zeiten.png', 'Zeiten'], ['20-mitarbeiter-abwesenheiten.png', 'Abwesenheiten'], ['21-mitarbeiter-ueberstunden.png', 'Überstunden'], ['21b-mitarbeiter-stammdaten.png', 'Stammdaten']]) {
    await guard(file, async () => { await go(`/team/${uid}`); await page.getByRole('tab', { name: tab }).click(); await snap(page, target, file); });
  }
  await guard('21c-team-neuer-mitarbeiter.png', async () => { await go('/team'); await page.getByRole('button', { name: 'Neuer Mitarbeiter' }).click(); await snap(page, target, '21c-team-neuer-mitarbeiter.png'); });
  await guard('22-kontrolle.png', async () => { await go('/kontrolle'); await snap(page, target, '22-kontrolle.png'); });

  /* Einstellungen */
  for (const [file, path] of [['24-einstellungen-allgemein.png', 'allgemein'], ['25-einstellungen-rechte.png', 'rechte'], ['26-einstellungen-office365.png', 'office365'], ['27-einstellungen-benachrichtigungen.png', 'benachrichtigungen'], ['28-einstellungen-feiertage.png', 'feiertage'], ['29-einstellungen-projekte.png', 'projekte']]) {
    await guard(file, async () => { await go(`/einstellungen/${path}`); await snap(page, target, file); });
  }

  /* Aufgaben */
  await guard('32-aufgaben-boards.png', async () => { await go('/aufgaben'); await snap(page, target, '32-aufgaben-boards.png'); });
  await guard('33-board.png', async () => { await go(`/aufgaben/${board.id}`); await snap(page, target, '33-board.png', { full: false }); });
  await guard('34-board-liste.png', async () => { await go(`/aufgaben/${board.id}`); await page.getByRole('button', { name: 'Liste', exact: true }).click(); await snap(page, target, '34-board-liste.png'); await page.getByRole('button', { name: 'Board', exact: true }).click(); });
  await guard('35-karte.png', async () => { await go(`/aufgaben/${board.id}/${first.id}`); await snap(page, target, '35-karte.png', { full: false }); });
  await guard('36-board-teilen.png', async () => { await go(`/aufgaben/${priv.id}`); await page.getByRole('button', { name: /Teilen/ }).click(); await snap(page, target, '36-board-teilen.png', { full: false }); await page.keyboard.press('Escape'); });
  await guard('37-board-filter-meine.png', async () => { await go(`/aufgaben/${board.id}`); await page.getByRole('button', { name: 'Nur meine Aufgaben' }).click(); await snap(page, target, '37-board-filter-meine.png', { full: false }); await page.getByRole('button', { name: 'Filter zurücksetzen' }).click(); });

  /* Konto, Rechtliches, Dunkelmodus */
  await guard('30-konto.png', async () => { await go('/konto'); await snap(page, target, '30-konto.png'); });
  await guard('90-impressum.png', async () => { await go('/impressum'); await snap(page, target, '90-impressum.png'); });
  await guard('91-datenschutz.png', async () => { await go('/datenschutz'); await snap(page, target, '91-datenschutz.png'); });
  await guard('31-dunkelmodus-uebersicht.png', async () => {
    await go('/start'); await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    if (target.name === 'ios') { await snap(page, target, '31-dunkelmodus-uebersicht.png'); } else await snap(page, target, '31-dunkelmodus-uebersicht.png');
    await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
  });
  await guard('38-dunkelmodus-board.png', async () => { await go(`/aufgaben/${board.id}`); await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark')); await snap(page, target, '38-dunkelmodus-board.png', { full: false }); await page.evaluate(() => document.documentElement.removeAttribute('data-theme')); });
  await ctx.close();

  /* Mitarbeiter-Sicht (Anna: mit Recht für Aufgaben) */
  const c2 = await browser.newContext({ ...target.opts, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  const p2 = await c2.newPage();
  const go2 = async (path) => { await p2.goto(`${BASE}${path}`); await settle(p2, 500); };
  if (target.name === 'ios') {
    /* Mitarbeiter ohne Recht „Aufgaben-Boards“: kein Menüpunkt Aufgaben */
    const c3 = await browser.newContext({ ...target.opts, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    const p3 = await c3.newPage();
    await login(p3, U.david);
    await guard('40a-ma-menue-ohne-aufgaben.png', async () => { await p3.goto(`${BASE}/start`); await settle(p3, 500); await p3.getByRole('button', { name: 'Menü öffnen' }).click(); await snap(p3, target, '40a-ma-menue-ohne-aufgaben.png', { full: false }); });
    await c3.close();
  }
  await login(p2, U.anna);
  await guard('40-ma-uebersicht.png', async () => { await go2('/start'); await snap(p2, target, '40-ma-uebersicht.png'); });
  await guard('42-ma-zeiterfassung.png', async () => { await go2('/zeit'); await snap(p2, target, '42-ma-zeiterfassung.png', { full: false }); });
  await guard('41-ma-abwesenheiten.png', async () => { await go2('/abwesenheiten'); await snap(p2, target, '41-ma-abwesenheiten.png'); });
  await guard('43-ma-aufgaben.png', async () => { await go2('/aufgaben'); await snap(p2, target, '43-ma-aufgaben.png'); });
  await guard('44-ma-board.png', async () => { await go2(`/aufgaben/${board.id}`); await snap(p2, target, '44-ma-board.png', { full: false }); });
  await guard('45-ma-privates-board-gesperrt.png', async () => { await go2('/team'); await snap(p2, target, '45-ma-kein-zugriff-umgeleitet.png', { full: false }); });
  await c2.close();
}

for (const t of targets) await run(t);

/* iOS-Anmeldung (Vorschlag für die native App): Adresse + Benutzername + Passwort */
const logoSrc = readFileSync(join(ROOT, 'web', 'src', 'logo-paths.ts'), 'utf8');
const strs = (name) => [...(logoSrc.match(new RegExp(`${name}[^=]*=\\s*\\[([\\s\\S]*?)\\]`))?.[1] ?? '').matchAll(/'([^']+)'|"([^"]+)"/g)].map((m) => m[1] ?? m[2]);
const mark = strs('LOGO_MARK'), text = strs('LOGO_TEXT');
const loginHtml = (state) => `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
:root{--bg:#f7f5f4;--surface:#fff;--border:#e7e1df;--text:#1b1415;--muted:#756b69;--primary:#8a100f;--danger:#c62828;--success:#167044}
*{box-sizing:border-box}body{margin:0;font-family:Inter,-apple-system,system-ui,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;display:grid;align-content:center;padding:0 24px}
svg{width:190px;display:block;margin:0 auto 28px}h1{font-size:1.5rem;text-align:center;margin:0 0 6px}p.sub{text-align:center;color:var(--muted);margin:0 0 26px;font-size:.95rem}
.grp{background:var(--surface);border:1px solid var(--border);border-radius:14px;overflow:hidden}.row{display:flex;align-items:center;gap:12px;padding:13px 16px;border-bottom:1px solid var(--border)}.row:last-child{border:0}
.row span{width:96px;color:var(--muted);font-size:.9rem}.row b{font-weight:500}.ph{color:#b3aaa8!important;font-weight:400!important}
.ok{margin:10px 4px 0;font-size:.85rem;color:var(--success)}.err{margin:10px 4px 0;font-size:.85rem;color:var(--danger)}.hint{margin:10px 4px 0;font-size:.8rem;color:var(--muted)}
.btn{margin-top:22px;background:var(--primary);color:#fff;text-align:center;padding:15px;border-radius:14px;font-weight:650}.btn.off{opacity:.45}
.foot{text-align:center;color:var(--muted);font-size:.8rem;margin-top:22px}</style>
<svg viewBox="96 101 544 282">${mark.map((d) => `<path d="${d}" fill="#8a100f"/>`).join('')}${text.map((d) => `<path d="${d}" fill="#111"/>`).join('')}</svg>
<h1>Anmelden</h1><p class="sub">${state === 'ok' ? 'Steuer-Pause' : 'Gib die Adresse deines Servers ein.'}</p>
<div class="grp">
<div class="row"><span>Server</span><b class="${state === 'empty' ? 'ph' : ''}">${state === 'empty' ? 'https://zeit.deine-firma.de' : state === 'wrongurl' ? 'https://example.org' : 'https://beta.steuer-pause.de'}</b></div>
<div class="row"><span>Benutzer</span><b class="${state === 'empty' || state === 'wrongurl' ? 'ph' : ''}">${state === 'empty' || state === 'wrongurl' ? 'E-Mail-Adresse' : 'anna.becker@steuer-pause.de'}</b></div>
<div class="row"><span>Passwort</span><b class="${state === 'empty' || state === 'wrongurl' ? 'ph' : ''}">${state === 'empty' || state === 'wrongurl' ? 'Passwort' : '••••••••••••'}</b></div></div>
${state === 'ok' ? '<div class="ok">✓ Server erkannt: Steuer-Pause Steuerberatungsgesellschaft mbH</div>' : ''}${state === 'wrongurl' ? '<div class="err">Unter dieser Adresse läuft kein Steuer-Pause-Server.</div>' : ''}${state === 'badpw' ? '<div class="err">E-Mail oder Passwort stimmt nicht.</div>' : ''}
${state === 'empty' ? '<div class="hint">Die Adresse erhältst du von deiner Teamleitung. Sie muss mit https:// beginnen.</div>' : ''}
<div class="btn ${state === 'empty' || state === 'wrongurl' ? 'off' : ''}">Anmelden</div>
<div class="foot">Passwort vergessen?</div></html>`;
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  const dir = join(OUT, 'ios'); mkdirSync(dir, { recursive: true });
  for (const [file, state] of [['00-login-leer.png', 'empty'], ['00b-login-server-erkannt.png', 'ok'], ['00c-login-falsche-adresse.png', 'wrongurl'], ['00d-login-falsches-passwort.png', 'badpw']]) {
    await page.setContent(loginHtml(state)); await page.waitForTimeout(200); await page.screenshot({ path: join(dir, file) });
  }
  await ctx.close();
}

await browser.close();
server.kill();
rmSync(dataDir, { recursive: true, force: true });
if (failed.length) { console.error(`\n${failed.length} Aufnahmen fehlgeschlagen:\n- ${failed.join('\n- ')}`); process.exitCode = 1; } else console.log('Alle Screenshots erzeugt.');
