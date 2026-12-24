import { createApp } from './app.js';
import { createAuthStore } from './auth/auth.store.js';
import { loadEnv, type Env } from './config/env.js';
import { createPool } from './database/pool.js';
import { monitorCommand, startMonitor } from './monitoring/monitor.js';

function readSettings(): Env {
  try {
    return loadEnv(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

const env = readSettings();
const pool = createPool(env);
const monitor = startMonitor(monitorCommand(env));
const app = createApp({
  checkDatabase: () => pool.query('SELECT 1'),
  authStore: createAuthStore(pool),
  appOrigin: env.APP_ORIGIN,
  isProduction: env.NODE_ENV === 'production',
  monitor,
});

const server = app.listen(env.PORT, env.HOST, (error) => {
  if (error) {
    console.error('Could not start:', error.message);
    process.exit(1);
  }
  console.log(`Backend running at http://${env.HOST}:${env.PORT}`);
});

function shutDown(): void {
  monitor.stop();
  server.close(() => {
    void pool.end().finally(() => process.exit(0));
  });
}

process.once('SIGINT', shutDown);
process.once('SIGTERM', shutDown);
