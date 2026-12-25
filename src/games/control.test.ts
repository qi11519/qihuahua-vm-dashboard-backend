import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { hashSessionToken } from '../auth/session.js';
import { parseSnapshot } from '../monitoring/snapshot.js';
import { testAppOptions } from '../testing/app-options.js';
import { createFakeAuthStore } from '../testing/fake-auth-store.js';
import { createGameControl, type RunCommand } from './control.js';
import type { GameServer } from './games.js';
import { buildGameVersion } from './version.js';

const ORIGIN = 'http://localhost:5173';
const GAME = '/api/admin/games/corekeeper';
const TOKEN = 'a'.repeat(43);

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const backup = {
  id: '20261225T075645Z',
  savedAt: '2026-12-25T07:56:45.000Z',
  sizeBytes: 5_100_755,
};

const game = (id: string, state: GameServer['state']): GameServer => ({
  id,
  name: id,
  state,
  runningSince: null,
  cpuPercent: null,
  memoryBytes: null,
  players: null,
  lastSavedAt: null,
});

async function setup(run?: RunCommand, others: GameServer[] = []) {
  let readable = true;
  const version = {
    installedAt: null,
    releasedAt: null,
    checkedAt: '',
    updateAvailable: true as boolean | null,
  };
  const store = {
    begin: vi.fn(async () => '7'),
    finish: vi.fn(async () => undefined),
  };
  const auth = createFakeAuthStore({ username: 'owner', passwordHash: 'x' });
  await auth.store.createSession(
    hashSessionToken(TOKEN),
    new Date(Date.now() + 60_000),
  );
  const app = createApp(
    testAppOptions({
      authStore: auth.store,
      monitor: {
        ...testAppOptions().monitor,
        getWorldBackups: () => [backup],
        getGameVersion: () => version,
        getGameServers: () =>
          readable
            ? {
                status: 'available',
                collectedAt: '',
                maintenance: null,
                servers: [game('corekeeper', 'stopped'), ...others],
              }
            : { status: 'unavailable' },
      },
      control: createGameControl(run, store, ['corekeeper', 'second']),
    }),
  );
  const get = (path: string) =>
    request(app).get(`${GAME}${path}`).set('Cookie', `session=${TOKEN}`);
  const act = (body: object, origin = ORIGIN) =>
    request(app)
      .post(`${GAME}/actions`)
      .set('Cookie', `session=${TOKEN}`)
      .set('Origin', origin)
      .send(body);
  const restore = (body: object) =>
    request(app)
      .post(`${GAME}/restore`)
      .set('Cookie', `session=${TOKEN}`)
      .set('Origin', ORIGIN)
      .send(body);
  const loseReadings = () => (readable = false);
  const update = (body: object) =>
    request(app)
      .post(`${GAME}/update`)
      .set('Cookie', `session=${TOKEN}`)
      .set('Origin', ORIGIN)
      .send(body);
  return { app, store, get, act, restore, update, version, loseReadings };
}

describe('game server controls', () => {
  it('refuses visitors and other websites', async () => {
    const run = vi.fn(async () => 'ok');
    const { app, act } = await setup(run);
    for (const path of ['/control', '/game-id']) {
      expect((await request(app).get(GAME + path)).status).toBe(401);
    }
    const visitor = await request(app)
      .post(`${GAME}/actions`)
      .set('Origin', ORIGIN)
      .send({ action: 'stop' });
    expect(visitor.status).toBe(401);
    expect((await act({ action: 'stop' }, 'https://evil.test')).status).toBe(
      403,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('restores only a listed backup, and only after typing RESTORE', async () => {
    const run = vi.fn(async () => 'error undone');
    const { app, store, get, act, restore } = await setup(run);
    expect((await request(app).get(`${GAME}/backups`)).status).toBe(401);
    const visitor = await request(app)
      .post(`${GAME}/restore`)
      .set('Origin', ORIGIN)
      .send({ backupId: backup.id, confirm: 'RESTORE' });
    expect(visitor.status).toBe(401);

    expect((await get('/backups')).body).toEqual({ backups: [backup] });
    expect((await restore({ backupId: backup.id })).status).toBe(400);
    expect(
      (await restore({ backupId: backup.id, confirm: 'restore' })).status,
    ).toBe(400);
    for (const backupId of ['20260101T000000Z', '../../etc', 'x; reboot']) {
      expect((await restore({ backupId, confirm: 'RESTORE' })).status).toBe(
        404,
      );
    }
    expect((await act({ action: 'restore' })).status).toBe(400);
    expect(run).not.toHaveBeenCalled();

    const accepted = await restore({ backupId: backup.id, confirm: 'RESTORE' });
    expect(accepted.status).toBe(202);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      `restore ${backup.id}`,
      'corekeeper',
    );
    expect(store.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: 'owner',
        action: `restore:${backup.id}`,
        target: 'corekeeper',
      }),
    );
    await vi.waitFor(() =>
      expect(store.finish).toHaveBeenCalledWith('7', 'undone'),
    );
  });

  it('runs one action at a time and records it', async () => {
    let answer: (value: string) => void = () => undefined;
    const run = vi.fn(() => new Promise<string>((done) => (answer = done)));
    const { store, get, act } = await setup(run);

    const response = await act({ action: 'restart' });
    expect(response.status).toBe(202);
    expect(response.body.running.action).toBe('restart');
    expect((await act({ action: 'stop' })).status).toBe(409);
    expect(run).toHaveBeenCalledExactlyOnceWith('restart', 'corekeeper');
    expect(store.begin).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        actor: 'owner',
        action: 'restart',
        target: 'corekeeper',
      }),
    );

    answer('ok');
    await vi.waitFor(() =>
      expect(store.finish).toHaveBeenCalledExactlyOnceWith('7', 'done'),
    );
    const { body } = await get('/control');
    expect(body.running).toBeNull();
    expect(body.last).toMatchObject({ action: 'restart', outcome: 'done' });
  });

  it.each([
    ['error backup', 'backup-failed'],
    ['error busy', 'busy'],
    ['error failed', 'failed'],
    ['something else', 'unknown'],
  ])('reports "%s" as %s', async (answer, outcome) => {
    const { store, act } = await setup(async () => answer);
    await act({ action: 'stop' });
    await vi.waitFor(() =>
      expect(store.finish).toHaveBeenCalledWith('7', outcome),
    );
  });

  it('does nothing if the action cannot be recorded', async () => {
    const run = vi.fn(async () => 'ok');
    const { store, get, act } = await setup(run);
    store.begin.mockRejectedValueOnce(new Error('database down'));
    expect((await act({ action: 'stop' })).status).toBe(500);
    expect(run).not.toHaveBeenCalled();
    expect((await get('/control')).body.running).toBeNull();
  });

  it('accepts only the three known actions', async () => {
    const run = vi.fn(async () => 'ok');
    const { act } = await setup(run);
    for (const body of [
      {},
      { action: 'stop; id' },
      { action: 'game-id' },
      { action: 'stop', extra: 1 },
    ]) {
      expect((await act(body)).status).toBe(400);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('reboots the VM only for the admin, and blocks game actions meanwhile', async () => {
    let answer: (value: string) => void = () => undefined;
    const run = vi.fn(() => new Promise<string>((done) => (answer = done)));
    const { app, store, get, act } = await setup(run);
    const reboot = (origin = ORIGIN) =>
      request(app).post('/api/admin/vm/reboot').set('Origin', origin);
    const cookie = `session=${TOKEN}`;

    expect((await reboot()).status).toBe(401);
    const foreign = await reboot('https://evil.test').set('Cookie', cookie);
    expect(foreign.status).toBe(403);
    expect(run).not.toHaveBeenCalled();

    const response = await reboot().set('Cookie', cookie);
    expect(response.status).toBe(202);
    expect(response.body.running.action).toBe('reboot');
    expect(run).toHaveBeenCalledExactlyOnceWith('reboot-vm', 'vm');
    expect((await act({ action: 'start' })).status).toBe(409);
    expect((await get('/control')).body.running).toBeNull();

    answer('error backup');
    await vi.waitFor(() =>
      expect(store.finish).toHaveBeenCalledExactlyOnceWith(
        '7',
        'backup-failed',
      ),
    );
    expect((await get('/control')).body.last).toBeNull();
  });

  it('does not treat the VM as a game', async () => {
    const run = vi.fn(async () => 'ok');
    const { app } = await setup(run);
    const response = await request(app)
      .post('/api/admin/games/vm/actions')
      .set('Cookie', `session=${TOKEN}`)
      .set('Origin', ORIGIN)
      .send({ action: 'restart' });
    expect(response.status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });

  it('is off without a control connection', async () => {
    const { get, act } = await setup();
    expect((await get('/control')).body.enabled).toBe(false);
    expect((await get('/game-id')).body).toEqual({ gameId: null });
    expect((await act({ action: 'stop' })).status).toBe(404);
  });

  it('shows only something that looks like a game ID', async () => {
    const good = await setup(async () => 'AbC123xyz789');
    expect((await good.get('/game-id')).body.gameId).toBe('AbC123xyz789');
    const bad = await setup(async () => 'error failed');
    expect((await bad.get('/game-id')).body.gameId).toBeNull();
  });
});

describe('one game server at a time', () => {
  const start = (games?: string[], confirm = 'CONFIRM') => ({
    action: 'start',
    ...(games && { replace: { games, confirm } }),
  });

  it('starts right away when no other game is on', async () => {
    for (const state of ['stopped', 'failed', 'not-installed'] as const) {
      const run = vi.fn(async () => 'ok');
      const { act } = await setup(run, [game('second', state)]);
      expect((await act(start())).status).toBe(202);
      expect(run).toHaveBeenCalledExactlyOnceWith('start', 'corekeeper');
    }
  });

  it('needs CONFIRM, for exactly the games that are on', async () => {
    const run = vi.fn(async () => 'ok');
    for (const state of [
      'running',
      'not-joinable',
      'changing',
      'unknown',
    ] as const) {
      const { act } = await setup(run, [game('second', state)]);
      expect((await act(start())).status).toBe(428);
      expect((await act(start(['second'], 'confirm'))).status).toBe(400);
      expect((await act(start(['third']))).status).toBe(428);
      expect((await act(start(['second', 'third']))).status).toBe(428);
    }
    // The other game stopped after the admin was asked.
    const { act } = await setup(run, [game('second', 'stopped')]);
    expect((await act(start(['second']))).status).toBe(428);
    expect(run).not.toHaveBeenCalled();
  });

  it('stops the other game first, and records both', async () => {
    const run = vi.fn(async () => 'ok');
    const { act, store, get } = await setup(run, [game('second', 'running')]);
    const response = await act(start(['second']));
    expect(response.status).toBe(202);
    expect(response.body.running.action).toBe('start');
    await vi.waitFor(() => expect(store.finish).toHaveBeenCalledTimes(2));
    expect(run.mock.calls).toEqual([
      ['stop', 'second'],
      ['start', 'corekeeper'],
    ]);
    expect(store.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: 'owner',
        action: 'stop',
        target: 'second',
      }),
    );
    expect((await get('/control')).body.last.outcome).toBe('done');
  });

  it.each([
    ['error backup', 'backup-failed'],
    ['error failed', 'failed'],
  ])('starts nothing when stopping says "%s"', async (answer, outcome) => {
    const run = vi.fn(async () => answer);
    const { act, get } = await setup(run, [game('second', 'running')]);
    await act(start(['second']));
    await vi.waitFor(async () =>
      expect((await get('/control')).body.last?.outcome).toBe(outcome),
    );
    expect(run).toHaveBeenCalledExactlyOnceWith('stop', 'second');
  });

  it('starts nothing when the other game cannot be controlled or seen', async () => {
    const run = vi.fn(async () => 'ok');
    const third = await setup(run, [game('third', 'running')]);
    expect((await third.act(start(['third']))).status).toBe(404);
    const blind = await setup(run);
    blind.loseReadings();
    expect((await blind.act(start())).status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('game updates', () => {
  it('start only for the admin, after typing UPDATE, when there is one', async () => {
    const run = vi.fn(async () => 'error undone');
    const { app, store, act, update, version } = await setup(run);
    const visitor = await request(app)
      .post(`${GAME}/update`)
      .set('Origin', ORIGIN)
      .send({ confirm: 'UPDATE' });
    expect(visitor.status).toBe(401);
    for (const body of [
      {},
      { confirm: 'update' },
      { confirm: 'UPDATE', x: 1 },
    ]) {
      expect((await update(body)).status).toBe(400);
    }
    expect((await act({ action: 'update' })).status).toBe(400);
    for (const nothing of [false, null]) {
      version.updateAvailable = nothing;
      expect((await update({ confirm: 'UPDATE' })).status).toBe(404);
    }
    expect(run).not.toHaveBeenCalled();

    version.updateAvailable = true;
    const accepted = await update({ confirm: 'UPDATE' });
    expect(accepted.status).toBe(202);
    expect(accepted.body.running.action).toBe('update');
    expect(run).toHaveBeenCalledExactlyOnceWith('update', 'corekeeper');
    await vi.waitFor(() =>
      expect(store.finish).toHaveBeenCalledWith('7', 'undone'),
    );
  });

  it.each([
    ['error download', 'download-failed'],
    ['error current', 'up-to-date'],
  ])('report "%s" as %s', async (answer, outcome) => {
    const { store, update } = await setup(async () => answer);
    await update({ confirm: 'UPDATE' });
    await vi.waitFor(() =>
      expect(store.finish).toHaveBeenCalledWith('7', outcome),
    );
  });

  it('are noticed by comparing builds, unless the check is old', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    const checked = now.getTime() / 1000;
    const available = (installed: number, newest: number, age = 0) =>
      buildGameVersion(
        parseSnapshot([
          `game-version corekeeper ${installed} 1797940143 ${newest} 0 ${checked - age}`,
        ]).games.corekeeper?.version,
        now,
      )?.updateAvailable;
    expect(available(100, 200)).toBe(true);
    expect(available(200, 200)).toBe(false);
    expect(available(300, 200)).toBe(false);
    expect(available(100, 200, 27 * 3_600)).toBeNull();
    expect(buildGameVersion(undefined, now)).toBeNull();
    const broken = parseSnapshot(['game-version corekeeper x 1 2 3 4']);
    expect(broken.games.corekeeper?.version).toBeUndefined();
  });
});
