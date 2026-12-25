import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../config/env.js';
import { buildGameServers } from '../games/games.js';
import { monitorCommand, startMonitor, type Monitor } from './monitor.js';
import { buildOverview } from './overview.js';
import { parseSnapshot } from './snapshot.js';

const first = `uptime 100.00
load 0.10 0.20 0.30
cores 4
cpu 1000 9000
memory 8000000 5000000 3000000
disk 60000 6000 54000
network 1000 500
service corekeeper loaded active 1766465955
service postgresql@16-main loaded failed 0
service docker not-found inactive 0
service secret-service loaded active 1766465955
usage corekeeper 5000000 2000000000
players corekeeper
player corekeeper Miner One
player corekeeper end
world corekeeper 1766546083`.split('\n');

const second = `uptime 105.00
cores 4
cpu 1100 9300
network 6000 1500
service corekeeper loaded active 1766465955
usage corekeeper 9000000 2000000000`.split('\n');

describe('readings', () => {
  it('turns a reading into an overview', () => {
    const overview = buildOverview(
      parseSnapshot(first),
      undefined,
      new Date(0),
    );
    expect(overview.memory?.totalBytes).toBe(8000000 * 1024);
    expect(overview.load).toEqual([0.1, 0.2, 0.3]);
    expect(overview.services).toEqual([
      {
        id: 'postgresql',
        name: 'PostgreSQL',
        state: 'failed',
        runningSince: null,
      },
      {
        id: 'docker',
        name: 'Docker',
        state: 'not-installed',
        runningSince: null,
      },
    ]);
  });

  it('describes game servers separately', () => {
    const [game] = buildGameServers(parseSnapshot(first), undefined);
    expect(game).toEqual({
      id: 'corekeeper',
      name: 'Core Keeper',
      state: 'running',
      runningSince: new Date(1766465955000).toISOString(),
      cpuPercent: null,
      memoryBytes: 2000000000,
      players: ['Miner One', 'end'],
      lastSavedAt: new Date(1766546083000).toISOString(),
    });
    // 4 CPU seconds over 5 seconds on 4 cores.
    const [later] = buildGameServers(
      parseSnapshot(second),
      parseSnapshot(first),
    );
    expect(later?.cpuPercent).toBeCloseTo(20);
    expect(later?.players).toBeNull();
  });

  it('hides live game values when the server is stopped', () => {
    const stopped = first.map((line) =>
      line.replace('corekeeper loaded active', 'corekeeper loaded inactive'),
    );
    expect(
      buildGameServers(parseSnapshot(stopped), undefined)[0],
    ).toMatchObject({
      state: 'stopped',
      runningSince: null,
      memoryBytes: null,
      players: null,
    });
  });

  it('never shows a game as running when nobody can join', () => {
    const broken = [...first, 'problem corekeeper steam 1766465955'];
    expect(buildGameServers(parseSnapshot(broken), undefined)[0]).toMatchObject(
      { state: 'not-joinable', runningSince: null, players: null },
    );
    const unclear = [...first, 'problem corekeeper other 1766465955'];
    expect(buildGameServers(parseSnapshot(unclear), undefined)[0]?.state).toBe(
      'running',
    );
  });

  it('lists world backups and ignores anything unclear', () => {
    const { games } = parseSnapshot([
      'world-backup corekeeper 20261225T075645Z 5100755',
      'world-backup corekeeper 20261399T075645Z 5',
      'world-backup corekeeper ../x 5',
      'world-backup corekeeper 20261225T043000Z',
    ]);
    expect(games.corekeeper?.worldBackups).toEqual([
      {
        id: '20261225T075645Z',
        savedAt: '2026-12-25T07:56:45.000Z',
        sizeBytes: 5100755,
      },
    ]);
  });

  it('works out CPU and network speed from two readings', () => {
    const overview = buildOverview(
      parseSnapshot(second),
      parseSnapshot(first),
      new Date(0),
    );
    expect(overview.cpu.usagePercent).toBe(25);
    expect(overview.network).toEqual({
      receivedBytesPerSecond: 1000,
      sentBytesPerSecond: 200,
    });
  });

  it('reports missing, broken or reset values as null, never zero', () => {
    const empty = buildOverview(
      parseSnapshot(['cpu x y', 'memory 1 2', 'disk', 'uptime -5']),
      undefined,
      new Date(0),
    );
    expect(empty).toMatchObject({
      uptimeSeconds: null,
      load: null,
      cpu: { usagePercent: null, cores: null },
      memory: null,
      disk: null,
      network: null,
    });
    expect(empty.services.every((item) => item.state === 'unknown')).toBe(true);

    const afterReboot = buildOverview(
      parseSnapshot(first),
      parseSnapshot(second),
      new Date(0),
    );
    expect(afterReboot.cpu.usagePercent).toBeNull();
    expect(afterReboot.network).toBeNull();
  });
});

describe('monitor process', () => {
  let monitor: Monitor | undefined;
  afterEach(() => {
    monitor?.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reads a running command, then reports old data as unavailable', async () => {
    const text = ['begin', ...first, 'end'].join('\n');
    monitor = startMonitor({
      file: process.execPath,
      args: [
        '-e',
        `console.log(${JSON.stringify(text)}); setInterval(() => {}, 1000)`,
      ],
    });
    expect(monitor.getOverview()).toEqual({ status: 'unavailable' });
    await vi.waitFor(
      () => expect(monitor?.getOverview().status).toBe('available'),
      { timeout: 5000 },
    );
    vi.useFakeTimers({ now: Date.now() + 21_000 });
    expect(monitor.getOverview()).toEqual({ status: 'unavailable' });
  });

  it('keeps the game log, hiding addresses, and starts over when told', async () => {
    const batch = (...lines: string[]) => ['begin', ...lines, 'end'];
    const text = [
      ...batch('log-start corekeeper', 'log corekeeper old line'),
      ...batch('log-start corekeeper', 'log corekeeper from 10.1.2.3'),
      ...batch('log corekeeper id 76561198000000000', 'log other nope'),
    ].join('\n');
    monitor = startMonitor({
      file: process.execPath,
      args: [
        '-e',
        `console.log(${JSON.stringify(text)}); setInterval(() => {}, 1000)`,
      ],
    });
    await vi.waitFor(
      () =>
        expect(
          monitor
            ?.getGameLog('corekeeper')
            .read(undefined, 0)
            .entries.map((entry) => entry.text),
        ).toEqual(['from [address]', 'id [id]']),
      { timeout: 5000 },
    );
  });

  it('survives a command that cannot start', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    monitor = startMonitor({ file: 'no-such-command-here', args: [] });
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
    expect(monitor.getOverview()).toEqual({ status: 'unavailable' });
  });

  it('only accepts a plain SSH alias', () => {
    const settings = {
      NODE_ENV: 'development',
      DB_HOST: '127.0.0.1',
      DB_PORT: '5433',
      DB_NAME: 'dashboard_dev',
      DB_USER: 'dashboard_dev',
      DB_PASSWORD: 'test-only-value',
    };
    expect(monitorCommand(loadEnv(settings))).toBeUndefined();
    expect(() =>
      loadEnv({
        ...settings,
        MONITOR_SOURCE: 'ssh',
        MONITOR_SSH_HOST: '-oProxyCommand=calc',
      }),
    ).toThrow(/MONITOR_SSH_HOST/);
  });
});
