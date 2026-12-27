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
      getWorldBackups: () => [
        {
          id: 'do-not-show',
          savedAt: '2026-12-24T08:00:00.000Z',
          sizeBytes: 987654321,
        },
        {
          id: 'do-not-show',
          savedAt: '2026-12-24T02:00:00.000Z',
          sizeBytes: 987654321,
        },
      ],
      getGameVersion: () => null,
      getResources: () => null,
      getUpdates: () => null,
      getDocker: () => null,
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

  it('see only when the world was last backed up', async () => {
    const response = await request(app).get('/api/public/games');
    expect(response.body.servers[0].lastBackedUpAt).toBe(
      '2026-12-24T08:00:00.000Z',
    );
    expect(response.text).not.toContain('2026-12-24T02:00');
    expect(response.text).not.toContain('987654321');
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
    ['/api/public/games/other/outages', 404],
    ['/api/public/games/vm/outages', 404],
    ['/api/public/outages', 404],
    ['/api/public/logs', 404],
    ['/api/public/database', 404],
    ['/api/public/docker', 404],
    ['/api/public/games/corekeeper/version', 404],
    ['/api/public/games/corekeeper/logs', 404],
  ])('get an error for %s', async (path, status) => {
    expect((await request(app).get(path)).status).toBe(status);
  });

  it('see when a game was down, but only a planned reason', async () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
    const response = await request(
      createApp(
        testAppOptions({
          outages: {
            getOutages: async () => ({
              recordedSince: ago(60),
              outages: [
                {
                  target: 'corekeeper',
                  startedAt: ago(1),
                  endedAt: null,
                  cause: 'crash',
                },
                {
                  target: 'vm',
                  startedAt: ago(2),
                  endedAt: ago(1.9),
                  cause: 'admin',
                },
                {
                  target: 'backend',
                  startedAt: ago(2),
                  endedAt: ago(1.9),
                  cause: 'vm',
                },
                {
                  target: 'website',
                  startedAt: ago(2),
                  endedAt: ago(1.9),
                  cause: 'unknown',
                },
                {
                  target: 'corekeeper',
                  startedAt: ago(3),
                  endedAt: ago(2.9),
                  cause: 'admin',
                },
                {
                  target: 'corekeeper',
                  startedAt: ago(4),
                  endedAt: ago(3.9),
                  cause: 'maintenance',
                },
                {
                  target: 'corekeeper',
                  startedAt: ago(5),
                  endedAt: ago(4.9),
                  cause: 'daily',
                },
                {
                  target: 'corekeeper',
                  startedAt: ago(31),
                  endedAt: ago(30.9),
                  cause: 'updates',
                },
              ],
            }),
          },
        }),
      ),
    ).get('/api/public/games/corekeeper/outages');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      outages: [
        {
          startedAt: expect.any(String),
          endedAt: null,
          planned: false,
          daily: false,
        },
        {
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          planned: false,
          daily: false,
        },
        {
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          planned: true,
          daily: false,
        },
        {
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          planned: true,
          daily: true,
        },
      ],
    });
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
