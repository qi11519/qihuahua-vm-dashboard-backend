import type { AppDependencies } from '../app.js';
import { createGameControl } from '../games/control.js';
import { createLogBuffer } from '../logs/log-buffer.js';
import type { History } from '../monitoring/history.store.js';
import { createFakeAuthStore } from './fake-auth-store.js';

const emptyHistory: History<never> = {
  from: new Date(0),
  to: new Date(3_600_000),
  bucketSeconds: 60,
  points: [],
};

/** Everything createApp needs, with no database, VM or logs behind it. */
export function testAppOptions(
  changes: Partial<AppDependencies> = {},
): AppDependencies {
  return {
    checkDatabase: async () => undefined,
    authStore: createFakeAuthStore().store,
    appOrigin: 'http://localhost:5173',
    isProduction: false,
    monitor: {
      getOverview: () => ({ status: 'unavailable' }),
      getGameServers: () => ({ status: 'unavailable' }),
      getGameLog: () => createLogBuffer(),
      getBackups: () => null,
      getWorldBackups: () => null,
      getGameVersion: () => null,
      getResources: () => null,
      getUpdates: () => null,
      getDocker: () => null,
    },
    history: {
      getStartMemory: async () => null,
      getHistory: async () => emptyHistory,
      getGameHistory: async () => emptyHistory,
    },
    outages: {
      getOutages: async () => ({ recordedSince: null, outages: [] }),
    },
    announcements: {
      get: async () => null,
      post: async () => undefined,
      remove: async () => undefined,
    },
    traffic: { getTraffic: async () => null },
    logs: { read: () => ({ instance: 'test', entries: [] }) },
    control: createGameControl(undefined, {
      begin: async () => '1',
      finish: async () => undefined,
    }),
    deployments: {
      read: async () => ({ checkedAt: null, stale: false, projects: [] }),
    },
    database: {
      read: async () => ({
        version: '16.0',
        startedAt: new Date(0),
        sizeBytes: 1,
        connections: { used: 1, limit: 100 },
        tables: [],
      }),
    },
    ...changes,
  };
}
