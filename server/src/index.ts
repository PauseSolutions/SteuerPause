import { buildApp } from './app.js';
import { recalcAbsenceDays } from './lib/services.js';
import { config } from './config.js';
import { createDb } from './db/index.js';
import { syncAll } from './lib/m365.js';
import { syncFromDatev } from './lib/datev.js';

if (config.isProd && !config.secretsKey) {
  console.error('SECRETS_KEY fehlt. Bitte als Umgebungsvariable setzen (langer zufälliger Text).');
  process.exit(1);
}
if (config.isProd && !config.databaseUrl) console.warn('Hinweis: DATABASE_URL ist nicht gesetzt – es wird die eingebettete Datenbank unter ' + config.pgliteDir + ' verwendet.');

const { db, close } = await createDb({ url: config.databaseUrl, dir: config.pgliteDir });
const app = await buildApp(db, { logger: { level: ['debug', 'info', 'warn', 'error', 'fatal', 'silent'].includes(process.env.LOG_LEVEL ?? '') ? process.env.LOG_LEVEL! : 'info' } });
// Gespeicherte Urlaubstage beim Start gegen Arbeitstage, Feiertage und Bundesländer prüfen und ggf. korrigieren (heilt auch Altdaten)
await recalcAbsenceDays(db).catch((e) => app.log.error(e, 'Neuberechnung der Urlaubstage fehlgeschlagen'));
await app.listen({ port: config.port, host: config.host });

// Sauberes Herunterfahren (Docker/Coolify senden SIGTERM): laufende Anfragen beenden, Datenbank schließen
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    app.log.info(`${signal} empfangen – fahre herunter`);
    app.close().then(close).then(() => process.exit(0), () => process.exit(1));
  });
}
// Office-365-Kalender: stündlicher Voll-Abgleich heilt verpasste Änderungen (ohne aktive Anbindung passiert nichts)
setInterval(() => { syncAll(db).catch((e) => app.log.warn(`Kalender-Abgleich fehlgeschlagen: ${(e as Error).message}`)); }, 3_600_000).unref();
// DATEV: Mandanten und Mitarbeiter stündlich abgleichen (die echten Daten liegen in DATEV; ohne aktive Anbindung passiert nichts)
const datevSync = () => syncFromDatev(db).catch((e) => app.log.warn(`DATEV-Abgleich fehlgeschlagen: ${(e as Error).message}`));
setTimeout(() => void datevSync(), 60_000).unref();
setInterval(() => void datevSync(), 3_600_000).unref();
