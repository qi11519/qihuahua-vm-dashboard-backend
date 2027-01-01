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
    '/api/public/games/corekeeper/memory',
    '/api/public/games/corekeeper/backups',
  ])('can open %s without logging in, and see nothing extra', async (path) => {
    const response = await request(app).get(path);
    expect(response.status).toBe(200);
    expect(response.text).not.toContain('do-not-show');
  });

  it('see when each backup was made, but nothing else about it', async () => {
    const path = '/api/public/games/corekeeper/backups';
    const response = await request(app).get(path);
    expect(response.body).toEqual({
      backups: ['2026-12-24T08:00:00.000Z', '2026-12-24T02:00:00.000Z'],
    });
    const none = await request(createApp(testAppOptions())).get(path);
    expect(none.body).toEqual({ backups: null });
    // The list with sizes, and restoring, stay with the admin.
    const admin = '/api/admin/games/corekeeper/';
    expect((await request(app).get(admin + 'backups')).status).toBe(401);
    expect((await request(app).post(admin + 'restore')).status).not.toBe(202);
    for (const page of ['backups', 'memory']) {
      const unknown = await request(app).get(`/api/public/games/other/${page}`);
      expect(unknown.status).toBe(404);
    }
  });

  it('see the memory of the game, but not of other services', async () => {
    const options = testAppOptions();
    const use = { name: 'x', cpuPercent: 1 };
    const response = await request(
      createApp({
        ...options,
        monitor: {
          ...options.monitor,
          getGameServers: () => ({
            status: 'available',
            collectedAt: '2026-12-24T10:00:00.000Z',
            maintenance: null,
            servers: [
              {
                id: 'corekeeper',
                name: 'Core Keeper',
                state: 'running',
                runningSince: '2026-12-24T09:00:00.000Z',
                cpuPercent: 1,
                memoryBytes: 300,
                players: [],
                lastSavedAt: null,
              },
            ],
          }),
          getResources: () => [
            { ...use, id: 'nginx.service', memoryBytes: 987, cacheBytes: 654 },
            {
              ...use,
              id: 'corekeeper.service',
              memoryBytes: 300,
              cacheBytes: 20,
            },
          ],
        },
        history: { ...options.history, getStartMemory: async () => 200 },
      }),
    ).get('/api/public/games/corekeeper/memory');
    expect(response.body).toEqual({
      memoryBytes: 300,
      cacheBytes: 20,
      startMemoryBytes: 200,
    });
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

  it('see when a game was down, with only a planned or VM reason', async () => {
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
          vm: false,
        },
        {
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          planned: false,
          daily: false,
          vm: true,
        },
        {
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          planned: false,
          daily: false,
          vm: false,
        },
        {
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          planned: true,
          daily: false,
          vm: false,
        },
        {
          startedAt: expect.any(String),
          endedAt: expect.any(String),
          planned: true,
          daily: true,
          vm: false,
        },
      ],
    });
  });

  it('see one entry when a VM reboot and game downtime overlap', async () => {
    const start = Date.now() - 86_400_000;
    const at = (minutes: number) => new Date(start + minutes * 60_000);
    const outage = (
      target: 'vm' | 'corekeeper',
      from: number,
      to: number,
      cause: 'reboot' | 'admin' | 'daily' | 'maintenance' | 'crash',
    ) => ({ target, startedAt: at(from), endedAt: at(to), cause });
    const response = await request(
      createApp(
        testAppOptions({
          outages: {
            getOutages: async () => ({
              recordedSince: at(-1000),
              outages: [
                // Down long before the VM was rebooted.
                outage('vm', 360, 362, 'reboot'),
                outage('corekeeper', 300, 363, 'crash'),
                outage('vm', 201, 203, 'reboot'),
                outage('corekeeper', 200, 204, 'maintenance'),
                outage('vm', 101, 103, 'reboot'),
                outage('corekeeper', 100, 102, 'daily'),
                outage('vm', 1, 3, 'admin'),
                outage('corekeeper', 0, 4, 'admin'),
              ],
            }),
          },
        }),
      ),
    ).get('/api/public/games/corekeeper/outages');
    const entry = (
      from: number,
      to: number,
      planned: boolean,
      vm: boolean,
    ) => ({
      startedAt: at(from).toISOString(),
      endedAt: at(to).toISOString(),
      planned,
      daily: false,
      vm,
    });
    expect(response.body).toEqual({
      outages: [
        entry(300, 363, false, false),
        entry(200, 204, true, true),
        entry(100, 103, false, true),
        entry(0, 4, false, true),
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
