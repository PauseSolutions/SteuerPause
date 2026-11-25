import { readFileSync } from 'node:fs';

/** Version aus der package.json des Servers (für /api/app-info) */
export const SERVER_VERSION: string = (() => {
  try { return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? '0'; } catch { return '0'; }
})();
