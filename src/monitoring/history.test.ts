import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameServer } from '../games/games.js';
import type { HistoryStore } from './history.store.js';
import type { AvailableOverview } from './overview.js';
import { createRecorder } from './recorder.js';
import { parseSnapshot } from './snapshot.js';

function reading(time: string, cpu: number | null): AvailableOverview {
  return {
    status: 'available',
    collectedAt: `2026-12-24T10:${time}.000Z`,
    uptimeSeconds: 1,
    load: null,
    cpu: { usagePercent: cpu, cores: 4 },
    memory: { totalBytes: 1000, availableBytes: 750, cacheBytes: 0 },
    disk: null,
    network: null,
    services: [],
  };
}

const game: GameServer = {
  id: 'corekeeper',
  name: 'Core Keeper',
  state: 'running',
  runningSince: null,
  cpuPercent: 5,
  memoryBytes: 1000,
  players: ['One', 'Two'],
  lastSavedAt: null,
};

function setup(save: HistoryStore['save'] = async () => undefined) {
  const store = {
    save: vi.fn(save),
    saveGame: vi.fn(async () => undefined),
    deleteExpired: vi.fn(async () => undefined),
    saveTraffic: vi.fn(async () => undefined),
  };
  const recordAll = createRecorder(store);
  const record = (overview: AvailableOverview) =>
    recordAll(
      overview,
      [game],
      {
        at: new Date(overview.collectedAt),
        bootedAt: new Date(0),
        receivedBytes: 10,
        sentBytes: 5,
      },
      parseSnapshot([]),
    );
  return { ...store, record };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('recorder', () => {
  it('saves one average per minute and leaves unknown values null', () => {
    const { save, record } = setup();
    record(reading('00:05', null));
    record(reading('00:10', 10));
    record(reading('00:55', 30));
    expect(save).not.toHaveBeenCalled();
    record(reading('01:00', 90));
    expect(save).toHaveBeenCalledExactlyOnceWith({
      at: new Date('2026-12-24T10:00:00.000Z'),
      cpuPercent: 20,
      memoryPercent: 25,
      diskPercent: null,
      receivedBytesPerSecond: null,
      sentBytesPerSecond: null,
    });
  });

  it('saves game servers too', () => {
    const { saveGame, record } = setup();
    record(reading('00:05', 1));
    record(reading('01:00', 1));
    expect(saveGame).toHaveBeenCalledExactlyOnceWith('corekeeper', {
      at: new Date('2026-12-24T10:00:00.000Z'),
      cpuPercent: 5,
      memoryBytes: 1000,
      playerCount: 2,
    });
  });

  it('saves the traffic totals once a minute', () => {
    const { saveTraffic, record } = setup();
    record(reading('00:05', 1));
    record(reading('00:10', 1));
    expect(saveTraffic).toHaveBeenCalledOnce();
    record(reading('01:05', 1));
    expect(saveTraffic).toHaveBeenCalledTimes(2);
  });

  it('deletes expired rows about once an hour', async () => {
    const { save, deleteExpired, record } = setup();
    for (let minute = 0; minute < 60; minute++) {
      record(reading(`${String(minute).padStart(2, '0')}:00`, 1));
    }
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(59));
    expect(deleteExpired).toHaveBeenCalledOnce();
  });

  it('keeps going when the database fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { save, record } = setup(async () => {
      throw new Error('database down');
    });
    record(reading('00:00', 1));
    record(reading('01:00', 1));
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
    record(reading('02:00', 1));
    expect(save).toHaveBeenCalledTimes(2);
  });
});
