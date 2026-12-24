import type { HistoryStore } from './history.store.js';
import type { OnReading } from './monitor.js';
import type { AvailableOverview } from './overview.js';
import type { TrafficStore } from './traffic.store.js';

const MINUTE_MS = 60_000;
const CLEAN_UP_EVERY_MS = 60 * MINUTE_MS;

type Values<Key extends string> = Record<Key, number | null>;

function percent(part: number, total: number): number | null {
  return total > 0 ? (part / total) * 100 : null;
}

function hostValues({ cpu, memory, disk, network }: AvailableOverview) {
  return {
    cpuPercent: cpu.usagePercent,
    memoryPercent: memory
      ? percent(memory.totalBytes - memory.availableBytes, memory.totalBytes)
      : null,
    diskPercent: disk ? percent(disk.usedBytes, disk.totalBytes) : null,
    receivedBytesPerSecond: network?.receivedBytesPerSecond ?? null,
    sentBytesPerSecond: network?.sentBytesPerSecond ?? null,
  };
}

function averages<Key extends string>(readings: Values<Key>[]): Values<Key> {
  const result = {} as Values<Key>;
  for (const key of Object.keys(readings[0] ?? {}) as Key[]) {
    const known = readings
      .map((reading) => reading[key])
      .filter((value) => value !== null);
    result[key] =
      known.length > 0
        ? known.reduce<number>((sum, value) => sum + value, 0) / known.length
        : null;
  }
  return result;
}

function reportFailure(error: unknown): void {
  console.error(
    'Could not save history:',
    error instanceof Error ? error.message : 'unknown error',
  );
}

/** Collects readings and hands over one average when each minute ends. */
function perMinute<Key extends string>(
  save: (at: Date, values: Values<Key>) => Promise<void>,
) {
  let minute: number | undefined;
  let readings: Values<Key>[] = [];

  return (time: number, values: Values<Key>): void => {
    const current = Math.floor(time / MINUTE_MS) * MINUTE_MS;
    if (minute !== undefined && current !== minute) {
      save(new Date(minute), averages(readings)).catch(reportFailure);
      readings = [];
    }
    minute = current;
    readings.push(values);
  };
}

type RecorderStore = Pick<HistoryStore, 'save' | 'saveGame' | 'deleteExpired'> &
  Pick<TrafficStore, 'saveTraffic'>;

/** Saves one averaged row per minute instead of every 5-second reading. */
export function createRecorder(store: RecorderStore): OnReading {
  let cleanedUpAt = -Infinity;
  const recordHost = perMinute<keyof ReturnType<typeof hostValues>>(
    async (at, values) => {
      await store.save({ at, ...values });
      if (at.getTime() - cleanedUpAt >= CLEAN_UP_EVERY_MS) {
        cleanedUpAt = at.getTime();
        await store.deleteExpired();
      }
    },
  );
  type RecordGame = ReturnType<
    typeof perMinute<'cpuPercent' | 'memoryBytes' | 'playerCount'>
  >;
  const recordGame = new Map<string, RecordGame>();

  let trafficSavedAt = -Infinity;

  return (overview, games, traffic): void => {
    const time = Date.parse(overview.collectedAt);
    if (traffic && time - trafficSavedAt >= MINUTE_MS) {
      trafficSavedAt = time;
      store.saveTraffic(traffic).catch(reportFailure);
    }
    recordHost(time, hostValues(overview));
    for (const { id, cpuPercent, memoryBytes, players } of games) {
      let record = recordGame.get(id);
      if (!record) {
        record = perMinute((at, values) =>
          store.saveGame(id, { at, ...values }),
        );
        recordGame.set(id, record);
      }
      record(time, {
        cpuPercent,
        memoryBytes,
        playerCount: players?.length ?? null,
      });
    }
  };
}
