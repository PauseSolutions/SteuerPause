import { count } from 'drizzle-orm';
import { config } from './config.js';
import { createDb } from './db/index.js';
import { settings, users, vacationEntitlements, workSchedules } from './db/schema.js';
import { hashPassword } from './lib/auth.js';

/**
 * Legt einen ersten Admin an (ADMIN_EMAIL / ADMIN_PASSWORD) und – mit DEMO=1 –
 * ein paar Beispieldaten. Läuft nur, wenn noch keine Benutzer existieren.
 */
const { db, close } = await createDb({ url: config.databaseUrl, dir: config.pgliteDir });
const today = new Date().toISOString().slice(0, 10);
const [{ n }] = (await db.select({ n: count() }).from(users)) as [{ n: number }];
if (n > 0) {
  console.log('Benutzer vorhanden – Seed übersprungen.');
} else {
  const email = process.env.ADMIN_EMAIL ?? 'admin@example.com';
  const password = process.env.ADMIN_PASSWORD ?? 'admin-change-me-now';
  if (config.isProd && (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 10)) {
    console.error('ADMIN_PASSWORD fehlt oder ist zu kurz (mindestens 10 Zeichen). Bitte als Umgebungsvariable setzen.');
    process.exit(1);
  }
  const [admin] = await db
    .insert(users)
    .values({ email, name: 'Administrator', role: 'chef', employmentStart: today, passwordHash: await hashPassword(password), mustChangePassword: config.isProd })
    .returning();
  await db.insert(settings).values({ id: 1, companyState: process.env.ADMIN_STATE ?? 'NW' }).onConflictDoNothing();
  await db.insert(workSchedules).values({ userId: admin!.id, validFrom: today, weeklyHours: 40 });
  await db.insert(vacationEntitlements).values({ userId: admin!.id, year: new Date().getFullYear(), days: 30 });
  console.log(`Admin angelegt: ${email} / ${password}  (bitte Passwort ändern!)`);
  if (process.env.DEMO) {
    // Die eigene Firma ist immer der „Kunde“. Es gibt bewusst keine Demo-Projekte – Projekte legt man selbst an.
    console.log('Demo-Daten angelegt.');
  }
}
await close();
