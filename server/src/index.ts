import { buildApp } from './app.js';
import { config } from './config.js';
import { createDb } from './db/index.js';

const { db } = await createDb({ url: config.databaseUrl, dir: config.pgliteDir });
const app = await buildApp(db, { logger: true });
await app.listen({ port: config.port, host: config.host });
