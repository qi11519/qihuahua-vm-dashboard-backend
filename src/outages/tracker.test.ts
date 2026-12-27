import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSnapshot } from '../monitoring/snapshot.js';
import type { OutageRecord, OutageStore } from './outage.store.js';
import { startOutageTracker, type OutageTracker } from './tracker.js';

const now = new Date('2026-12-25T06:00:00Z');
const at = (minutesAgo: number) =>
  new Date(now.getTime() - minutesAgo * 60_000);
const seconds = (minutesAgo: number) => at(minutesAgo).getTime() / 1000;

let tracker: OutageTracker | undefined;
afterEach(async () => {
  await tracker?.stop();
  vi.restoreAllMocks();
});

async function setUp(ownOutage: OutageRecord | null = null) {
  const recorded: OutageRecord[] = [];
  const store = {
    registerStart: vi.fn(async () => ownOutage),
    beat: vi.fn(async () => undefined),
    record: vi.fn(async (outage: OutageRecord) => {
      recorded.push(outage);
    }),
    closeOpen: vi.fn(async () => undefined),
    getOutages: async () => ({ recordedSince: null, outages: [] }),
  } satisfies OutageStore;
  const started = startOutageTracker(store, { startedAt: now, build: 'a' });
  tracker = started;
  await vi.waitFor(() => expect(store.registerStart).toHaveBeenCalled());
  await new Promise((resolve) => setImmediate(resolve));
  const read = async (...lines: string[]) => {
    started.onReading(parseSnapshot(['uptime 600000', ...lines]), now);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { store, recorded, read, tracker: started };
}

const game = (active: string, since: number, stopped: number, restarts = 0) =>
  `service corekeeper loaded ${active} ${since} ${stopped} ${restarts}`;

describe('outage history', () => {
  it('records a restart once and blames a software update', async () => {
    const { recorded, read } = await setUp();
    const lines = [
      game('active', seconds(10), seconds(11)),
      `update-run ${seconds(13)} ${seconds(12)}`,
    ];
    await read(...lines);
    await read(...lines);
    expect(recorded).toEqual([
      {
        target: 'corekeeper',
        startedAt: at(11),
        endedAt: at(10),
        cause: 'updates',
      },
    ]);
  });

  it('tells maintenance, crashes and other stops apart', async () => {
    const { recorded, read } = await setUp();
    await read(
      game('active', seconds(10), seconds(11)),
      `update-run ${seconds(12)} ${seconds(11)}`,
      `maintenance-last ${seconds(12)} ${seconds(9)} done`,
    );
    await read(game('active', seconds(4), seconds(5), 1));
    await read(game('inactive', seconds(4), seconds(2)));
    await read(game('failed', seconds(4), seconds(1)));
    expect(recorded.map(({ cause, endedAt }) => [cause, endedAt])).toEqual([
      ['maintenance', at(10)],
      ['crash', at(4)],
      ['unknown', null],
      ['crash', null],
    ]);
  });

  it('recognises the daily restart, but not a later stop', async () => {
    const { recorded, read } = await setUp();
    const daily = `daily-restart corekeeper ${seconds(12)} ${seconds(9)}`;
    // The result is written a little after the game is back.
    await read(game('active', seconds(10), seconds(11)));
    await read(game('active', seconds(10), seconds(11)), daily);
    await read(game('active', seconds(4), seconds(5)), daily);
    await read(
      game('active', seconds(10), seconds(11)),
      'daily-restart corekeeper x',
    );
    expect(recorded.map(({ cause }) => cause)).toEqual([
      'unknown',
      'daily',
      'unknown',
      'unknown',
    ]);
  });

  it('records nothing without a stop, or from an older VM script', async () => {
    const { store, recorded, read } = await setUp();
    await read(game('active', seconds(10), 0));
    await read(`service corekeeper loaded active ${seconds(10)}`);
    expect(recorded).toEqual([]);
    // Once for before this start and once for since then, not on every reading.
    expect(store.closeOpen).toHaveBeenCalledTimes(2);
  });

  it('records when nobody could join, and the restart that fixed it', async () => {
    const { store, recorded, read } = await setUp();
    const broken = [
      game('active', seconds(10), 0),
      `problem corekeeper steam ${seconds(10)}`,
    ];
    await read(...broken);
    await read(...broken);
    expect(recorded).toEqual([
      {
        target: 'corekeeper',
        startedAt: at(10),
        endedAt: null,
        cause: 'steam',
      },
    ]);

    await read(game('active', seconds(4), seconds(5)));
    await read(game('active', seconds(4), seconds(5)));
    expect(store.closeOpen).toHaveBeenCalledWith('corekeeper', at(5));
    expect(recorded[1]).toEqual({
      target: 'corekeeper',
      startedAt: at(5),
      endedAt: at(4),
      cause: 'steam',
    });

    // A later stop has nothing to do with the old problem.
    await read(game('active', seconds(1), seconds(2)));
    expect(recorded.at(-1)?.cause).toBe('unknown');
  });

  it('records a VM reboot, and not again on the next reading', async () => {
    const { recorded, read } = await setUp({
      target: 'backend',
      startedAt: at(9),
      endedAt: now,
      cause: 'crash',
    });
    await read('uptime 300');
    await read('uptime 300');
    expect(recorded).toEqual([
      { target: 'vm', startedAt: at(9), endedAt: at(5), cause: 'reboot' },
    ]);
  });

  it('tries again after the database was away, and marks a clean stop', async () => {
    const problem = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const { store, recorded, read, tracker: running } = await setUp();
    store.record.mockRejectedValueOnce(new Error('away'));
    const line = game('active', seconds(10), seconds(11));
    await read(line);
    await read(line);
    expect(recorded).toHaveLength(1);
    expect(problem).toHaveBeenCalledOnce();
    await running.stop();
    expect(store.beat).toHaveBeenLastCalledWith(true);
  });
});
