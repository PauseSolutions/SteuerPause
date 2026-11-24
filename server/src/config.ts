export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  /** leer = eingebettetes PostgreSQL (PGlite) unter ./data – nur für Entwicklung/Test */
  databaseUrl: process.env.DATABASE_URL ?? '',
  pgliteDir: process.env.PGLITE_DIR ?? './data/pglite',
  timezone: process.env.APP_TIMEZONE ?? 'Europe/Berlin',
  isProd: process.env.NODE_ENV === 'production',
  /** Schlüssel zum Verschlüsseln gespeicherter Zugangsdaten (z. B. Microsoft-Client-Secret). In Produktion Pflicht. */
  secretsKey: process.env.SECRETS_KEY ?? '',
  /** Microsoft Graph / Anmeldung – überschreibbar (Tests nutzen einen simulierten Server) */
  graphBase: process.env.GRAPH_BASE_URL ?? 'https://graph.microsoft.com/v1.0',
  loginBase: process.env.LOGIN_BASE_URL ?? 'https://login.microsoftonline.com',
  /** Wartezeit zwischen Wiederholungen eines fehlgeschlagenen Kalender-Abgleichs */
  syncRetryMs: Number(process.env.SYNC_RETRY_MS ?? 3000),
  sessionDays: 14,
  /** Sitzungen nativer Apps (Bearer-Token); verlängern sich bei Nutzung */
  appSessionDays: 30,
  /** Login-Versuche pro Minute und IP */
  loginRateMax: Number(process.env.LOGIN_RATE_MAX ?? 10),
  webDist: process.env.WEB_DIST ?? new URL('../../web/dist', import.meta.url).pathname,
};
