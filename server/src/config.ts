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
  /** Anzahl vertrauenswürdiger Reverse-Proxys (Coolify/Traefik = 1). Nur deren X-Forwarded-For zählt – sonst ließe sich die IP-Begrenzung durch einen gefälschten Header umgehen. */
  trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 1),
  /** Zusätzlicher CSRF-Schutz: Schreibende Anfragen mit fremdem Origin-Header werden abgelehnt (Standard: in Produktion an) */
  originCheck: (process.env.ORIGIN_CHECK ?? (process.env.NODE_ENV === 'production' ? 'on' : 'off')) === 'on',
  /** Anfragen pro Minute und IP an /api (0 = aus; Standard: in Produktion 1500) */
  globalRateMax: Number(process.env.GLOBAL_RATE_MAX ?? (process.env.NODE_ENV === 'production' ? 1500 : 0)),
  loginRateMax: Number(process.env.LOGIN_RATE_MAX ?? 10),
  webDist: process.env.WEB_DIST ?? new URL('../../web/dist', import.meta.url).pathname,
};
