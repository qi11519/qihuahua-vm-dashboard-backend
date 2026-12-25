import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createAnnouncementStore } from './announcements/announcement.store.js';
import { createApp } from './app.js';
import { createAuthStore } from './auth/auth.store.js';
import { loadEnv, type Env } from './config/env.js';
import { createDatabaseReader } from './database/details.js';
import { createPool } from './database/pool.js';
import { captureConsole, createLogBuffer } from './logs/log-buffer.js';
import { createDeploymentReader } from './deployments/deployments.js';
import { createActionStore } from './games/action.store.js';
import { createGameControl, sshControl } from './games/control.js';
import { createHistoryStore } from './monitoring/history.store.js';
import { monitorCommand, startMonitor } from './monitoring/monitor.js';
import { createRecorder } from './monitoring/recorder.js';
import { createTrafficStore } from './monitoring/traffic.store.js';
import { createOutageStore } from './outages/outage.store.js';
import { startOutageTracker } from './outages/tracker.js';

function readSettings(): Env {
  try {
    return loadEnv(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

const startedAt = new Date();
const logs = createLogBuffer();
captureConsole(logs);

const env = readSettings();
const pool = createPool(env);
const history = createHistoryStore(pool);
const traffic = createTrafficStore(pool);
const outages = createOutageStore(pool);
const tracker = startOutageTracker(outages, {
  startedAt,
  // The time this file was built, so it differs for every release.
  build: statSync(fileURLToPath(import.meta.url)).mtime.toISOString(),
});
const record = createRecorder({ ...history, ...traffic });
const monitor = startMonitor(
  monitorCommand(env),
  (overview, games, counter, snapshot) => {
    record(overview, games, counter, snapshot);
    tracker.onReading(snapshot);
  },
);
const app = createApp({
  checkDatabase: () => pool.query('SELECT 1'),
  authStore: createAuthStore(pool),
  appOrigin: env.APP_ORIGIN,
  isProduction: env.NODE_ENV === 'production',
  monitor,
  history,
  outages,
  announcements: createAnnouncementStore(pool),
  traffic,
  logs,
  control: createGameControl(sshControl(env), createActionStore(pool)),
  deployments: createDeploymentReader(),
  database: createDatabaseReader(pool),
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
    void tracker
      .stop()
      .then(() => pool.end())
      .finally(() => process.exit(0));
  });
}

process.once('SIGINT', shutDown);
process.once('SIGTERM', shutDown);
