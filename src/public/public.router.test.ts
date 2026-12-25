import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createLogBuffer } from '../logs/log-buffer.js';
import { testAppOptions } from '../testing/app-options.js';

const app = createApp(
  testAppOptions({
    monitor: {
      getOverview: () => ({
        status: 'available',
        collectedAt: '2026-12-24T10:00:00.000Z',
        uptimeSeconds: 1,
        load: [0, 0, 0],
        cpu: { usagePercent: 5, cores: 4 },
        memory: null,
        disk: null,
        network: null,
        services: [],
        // Stands in for something private added later.
        privateValue: 'do-not-show',
      }),
      getGameServers: () => ({
        status: 'available',
        collectedAt: '2026-12-24T10:00:00.000Z',
        maintenance: {
          state: 'planned',
          at: '2026-12-24T22:00:00.000Z',
          privateValue: 'do-not-show',
        },
        servers: [
          {
            id: 'corekeeper',
            name: 'Core Keeper',
            state: 'running',
            runningSince: null,
            cpuPercent: null,
            memoryBytes: null,
            players: ['Miner One'],
            lastSavedAt: null,
            privateValue: 'do-not-show',
          },
        ],
      }),
      getBackups: () => null,
      getResources: () => null,
      getUpdates: () => null,
      getGameLog: () => createLogBuffer(),
    },
  }),
);

describe('visitors', () => {
  it.each([
    '/api/public/overview',
    '/api/public/history?range=1h',
    '/api/public/games',
    '/api/public/games/corekeeper/history?range=7d',
  ])('can open %s without logging in, and see nothing extra', async (path) => {
    const response = await request(app).get(path);
    expect(response.status).toBe(200);
    expect(response.text).not.toContain('do-not-show');
  });

  it('see planned maintenance', async () => {
    const response = await request(app).get('/api/public/games');
    expect(response.body.maintenance.state).toBe('planned');
  });

  it('see player names, as the owner chose', async () => {
    const response = await request(app).get('/api/public/games');
    expect(response.body.servers[0].players).toEqual(['Miner One']);
  });

  it.each([
    ['/api/public/history?range=1y', 400],
    ['/api/public/games/corekeeper/history', 400],
    ['/api/public/games/other/history?range=1h', 404],
    ['/api/public/logs', 404],
    ['/api/public/games/corekeeper/logs', 404],
  ])('get an error for %s', async (path, status) => {
    expect((await request(app).get(path)).status).toBe(status);
  });

  it('cannot change anything', async () => {
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const response = await request(app)[method]('/api/public/games');
      expect(response.status).toBe(404);
    }
  });

  it('are slowed down after 120 requests a minute', async () => {
    const fresh = createApp(testAppOptions());
    for (let count = 0; count < 120; count++) {
      await request(fresh).get('/api/public/overview');
    }
    const response = await request(fresh).get('/api/public/overview');
    expect(response.status).toBe(429);
  });
});
