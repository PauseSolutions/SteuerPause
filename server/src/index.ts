import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb } from './db/index.js';
import { syncAll } from './lib/m365.js';

const { db } = await createDb({ url: config.databaseUrl, dir: config.pgliteDir });
const app = await buildApp(db, { logger: true });
await app.listen({ port: config.port, host: config.host });
// Office-365-Kalender: stündlicher Voll-Abgleich heilt verpasste Änderungen (ohne aktive Anbindung passiert nichts)
setInterval(() => { syncAll(db).catch((e) => app.log.warn(`Kalender-Abgleich fehlgeschlagen: ${(e as Error).message}`)); }, 3_600_000).unref();
