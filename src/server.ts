import { createApp } from './app.js';
import { createAuthStore } from './auth/auth.store.js';
import { loadEnv, type Env } from './config/env.js';
import { createPool } from './database/pool.js';
import { captureConsole, createLogBuffer } from './logs/log-buffer.js';
import { createDeploymentReader } from './deployments/deployments.js';
import { createActionStore } from './games/action.store.js';
import { createGameControl, sshControl } from './games/control.js';
import { createHistoryStore } from './monitoring/history.store.js';
import { monitorCommand, startMonitor } from './monitoring/monitor.js';
import { createRecorder } from './monitoring/recorder.js';
import { createTrafficStore } from './monitoring/traffic.store.js';

function readSettings(): Env {
  try {
    return loadEnv(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

const logs = createLogBuffer();
captureConsole(logs);

const env = readSettings();
const pool = createPool(env);
const history = createHistoryStore(pool);
const traffic = createTrafficStore(pool);
const monitor = startMonitor(
  monitorCommand(env),
  createRecorder({ ...history, ...traffic }),
);
const app = createApp({
  checkDatabase: () => pool.query('SELECT 1'),
  authStore: createAuthStore(pool),
  appOrigin: env.APP_ORIGIN,
  isProduction: env.NODE_ENV === 'production',
  monitor,
  history,
  traffic,
  logs,
  control: createGameControl(sshControl(env), createActionStore(pool)),
  deployments: createDeploymentReader(),
  logRequest: (line) => console.log(line),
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
