import { existsSync } from 'node:fs';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { config } from './config.js';
import type { Db } from './db/index.js';
import { tokenFromRequest, userFromToken } from './lib/auth.js';
import { defaultCode, HttpError } from './lib/http.js';
import { absenceRoutes } from './routes/absences.js';
import { authRoutes } from './routes/auth.js';
import { holidayRoutes } from './routes/holidays.js';
import { integrationRoutes } from './routes/integrations.js';
import { notificationRoutes } from './routes/notifications.js';
import { boardRoutes } from './routes/boards.js';
import { apiKeyRoutes } from './routes/apiKeys.js';
import { invoicingRoutes } from './routes/invoicing.js';
import { permissionRoutes } from './routes/permissions.js';
import { clientRoutes } from './routes/clients.js';
import { oversightRoutes } from './routes/oversight.js';
import { reportRoutes } from './routes/reports.js';
import { settingsRoutes } from './routes/settings.js';
import { timeRoutes } from './routes/time.js';
import { userRoutes } from './routes/users.js';

export async function buildApp(db: Db, opts: { logger?: boolean | { level: string } } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 8 * 1024 * 1024 }); // Platz für große Abgleiche (/time/sync)

  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:'], frameSrc: ["'self'", 'blob:'], objectSrc: ["'self'", 'blob:'] } } });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    req.user = await userFromToken(db, tokenFromRequest(req));
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.code(400).send({ error: `${first?.path.join('.') || 'Eingabe'}: ${first?.message ?? 'ungültig'}`, code: 'validation' });
    }
    // Datenbank-Regel „keine Doppelbuchung“ (Exclusion-Constraint) – z. B. bei gleichzeitigen Anfragen oder /time/sync
    const pgCode = (err as { code?: string; cause?: { code?: string } }).cause?.code ?? (err as { code?: string }).code;
    if (pgCode === '23P01') return reply.code(409).send({ error: 'Überschneidung: In diesem Zeitraum gibt es schon eine Zeit. Zeiten dürfen nicht doppelt gebucht werden.', code: 'time_overlap' });
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message, code: defaultCode(err.statusCode) });
    req.log.error(err);
    return reply.code(500).send({ error: 'Interner Fehler', code: 'internal' });
  });

  await app.register(
    async (api) => {
      api.get('/health', async () => ({ ok: true }));
      await api.register(authRoutes(db));
      await api.register(userRoutes(db));
      await api.register(clientRoutes(db));
      await api.register(timeRoutes(db));
      await api.register(absenceRoutes(db));
      await api.register(holidayRoutes(db));
      await api.register(settingsRoutes(db));
      await api.register(integrationRoutes(db));
      await api.register(notificationRoutes(db));
      await api.register(reportRoutes(db));
      await api.register(oversightRoutes(db));
      await api.register(permissionRoutes(db));
      await api.register(apiKeyRoutes(db));
      await api.register(invoicingRoutes(db));
      await api.register(boardRoutes(db));
    },
    { prefix: '/api' },
  );

  // Produktion: gebautes Frontend ausliefern (SPA-Fallback)
  if (existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Nicht gefunden' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
