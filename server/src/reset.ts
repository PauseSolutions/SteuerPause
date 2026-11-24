import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { config } from './config.js';

/**
 * Setzt die Datenbank komplett zurück (ALLE Daten werden gelöscht). Danach legt `db:seed` den ersten Chef neu an.
 *
 * - Eingebettete Entwicklungs-Datenbank (PGlite, ohne DATABASE_URL): der Datenordner wird gelöscht.
 * - Echtes PostgreSQL (DATABASE_URL): nur mit RESET_CONFIRM=ja – löscht das Schema „public“ und die Migrationstabelle.
 *   Die Tabellen entstehen beim nächsten Start/Seed automatisch wieder.
 */
if (!config.databaseUrl) {
  const dir = resolve(config.pgliteDir);
  // Sicherheitsnetz: nur Ordner löschen, die wirklich der PGlite-Datenordner sind
  if (!/pglite/i.test(dir)) {
    console.error(`Abbruch: „${dir}“ sieht nicht wie ein PGlite-Datenordner aus.`);
    process.exit(1);
  }
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
    console.log(`Alle Daten gelöscht (${dir}).`);
  } else {
    console.log('Es gab keine Daten – nichts zu löschen.');
  }
} else {
  if (process.env.RESET_CONFIRM !== 'ja') {
    console.error('Das löscht ALLE Daten in der PostgreSQL-Datenbank. Zur Bestätigung erneut ausführen mit:\n  RESET_CONFIRM=ja npm run db:reset');
    process.exit(1);
  }
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE');
  await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
  await pool.query('CREATE SCHEMA public');
  await pool.end();
  console.log('Alle Daten in der PostgreSQL-Datenbank gelöscht.');
}
