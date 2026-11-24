export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  /** leer = eingebettetes PostgreSQL (PGlite) unter ./data – nur für Entwicklung/Test */
  databaseUrl: process.env.DATABASE_URL ?? '',
  pgliteDir: process.env.PGLITE_DIR ?? './data/pglite',
  timezone: process.env.APP_TIMEZONE ?? 'Europe/Berlin',
  isProd: process.env.NODE_ENV === 'production',
  sessionDays: 14,
  webDist: process.env.WEB_DIST ?? new URL('../../web/dist', import.meta.url).pathname,
};
