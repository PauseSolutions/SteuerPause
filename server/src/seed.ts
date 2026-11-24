import { count } from 'drizzle-orm';
import { config } from './config.js';
import { createDb } from './db/index.js';
import { customers, projects, services, users, vacationEntitlements, workSchedules } from './db/schema.js';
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
  const [admin] = await db
    .insert(users)
    .values({ email, name: 'Administrator', role: 'chef', state: process.env.ADMIN_STATE ?? 'NW', employmentStart: today, passwordHash: await hashPassword(password) })
    .returning();
  await db.insert(workSchedules).values({ userId: admin!.id, validFrom: today, weeklyHours: 40 });
  await db.insert(vacationEntitlements).values({ userId: admin!.id, year: new Date().getFullYear(), days: 30 });
  console.log(`Admin angelegt: ${email} / ${password}  (bitte Passwort ändern!)`);
  if (process.env.DEMO) {
    const [c] = await db.insert(customers).values({ name: 'Muster GmbH', number: 'K-1001', hourlyRateCents: 9500 }).returning();
    await db.insert(projects).values([
      { customerId: c!.id, name: 'Website-Relaunch', hourlyRateCents: 11000 },
      { customerId: c!.id, name: 'Wartung & Support' },
    ]);
    await db.insert(services).values([{ name: 'Entwicklung' }, { name: 'Beratung' }, { name: 'Support' }]);
    console.log('Demo-Daten angelegt.');
  }
}
await close();
