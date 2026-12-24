import type { HistoryStore, MetricSample } from './history.store.js';
import type { AvailableOverview } from './overview.js';

const MINUTE_MS = 60_000;
const CLEAN_UP_EVERY_MINUTES = 60;

type Values = Omit<MetricSample, 'at'>;

function percent(part: number, total: number): number | null {
  return total > 0 ? (part / total) * 100 : null;
}

function toValues({ cpu, memory, disk, network }: AvailableOverview): Values {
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

function average(readings: Values[], key: keyof Values): number | null {
  const known = readings
    .map((reading) => reading[key])
    .filter((value) => value !== null);
  return known.length > 0
    ? known.reduce((sum, value) => sum + value, 0) / known.length
    : null;
}

/** Saves one averaged row per minute instead of every 5-second reading. */
export function createRecorder(
  store: Pick<HistoryStore, 'save' | 'deleteExpired'>,
): (overview: AvailableOverview) => void {
  let minute: number | undefined;
  let readings: Values[] = [];
  let savedMinutes = 0;

  async function saveMinute(at: Date, values: Values[]): Promise<void> {
    try {
      await store.save({
        at,
        cpuPercent: average(values, 'cpuPercent'),
        memoryPercent: average(values, 'memoryPercent'),
        diskPercent: average(values, 'diskPercent'),
        receivedBytesPerSecond: average(values, 'receivedBytesPerSecond'),
        sentBytesPerSecond: average(values, 'sentBytesPerSecond'),
      });
      if (savedMinutes++ % CLEAN_UP_EVERY_MINUTES === 0) {
        await store.deleteExpired();
      }
    } catch (error) {
      console.error(
        'Could not save VM history:',
        error instanceof Error ? error.message : 'unknown error',
      );
    }
  }

  return (overview) => {
    const time = Date.parse(overview.collectedAt);
    const current = Math.floor(time / MINUTE_MS) * MINUTE_MS;
    if (minute !== undefined && current !== minute) {
      void saveMinute(new Date(minute), readings);
      readings = [];
    }
    minute = current;
    readings.push(toValues(overview));
  };
}
