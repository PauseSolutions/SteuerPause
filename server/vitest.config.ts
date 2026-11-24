import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { env: { LOGIN_RATE_MAX: '100000' } } });
