import { toState, type ServiceState } from './service-state.js';
import type { Snapshot } from './snapshot.js';

export interface ServiceOverview {
  id: string;
  name: string;
  state: ServiceState;
  /** When it last started, if it is running. */
  runningSince: string | null;
}

/** Values are null when they could not be measured, never zero. */
export interface AvailableOverview {
  status: 'available';
  collectedAt: string;
  uptimeSeconds: number | null;
  load: [number, number, number] | null;
  cpu: { usagePercent: number | null; cores: number | null };
  memory: Snapshot['memory'] | null;
  disk: Snapshot['disk'] | null;
  network: {
    receivedBytesPerSecond: number;
    sentBytesPerSecond: number;
  } | null;
  services: ServiceOverview[];
}

export type Overview = AvailableOverview | { status: 'unavailable' };

/** Only services listed here are ever shown. Games have their own list. */
const registeredServices = [
  { id: 'postgresql', name: 'PostgreSQL', unit: 'postgresql@16-main' },
  { id: 'docker', name: 'Docker', unit: 'docker' },
];

function cpuPercent(current: Snapshot, previous?: Snapshot): number | null {
  if (!current.cpu || !previous?.cpu) return null;
  const busy = current.cpu.busy - previous.cpu.busy;
  const idle = current.cpu.idle - previous.cpu.idle;
  if (busy < 0 || idle < 0 || busy + idle === 0) return null;
  return (busy / (busy + idle)) * 100;
}

function networkSpeed(
  current: Snapshot,
  previous?: Snapshot,
): AvailableOverview['network'] {
  if (!current.network || !previous?.network) return null;
  const seconds = (current.uptimeSeconds ?? 0) - (previous.uptimeSeconds ?? 0);
  const received =
    current.network.receivedBytes - previous.network.receivedBytes;
  const sent = current.network.sentBytes - previous.network.sentBytes;
  if (seconds <= 0 || received < 0 || sent < 0) return null;
  return {
    receivedBytesPerSecond: received / seconds,
    sentBytesPerSecond: sent / seconds,
  };
}

/** CPU and network need two readings, so they are null at first. */
export function buildOverview(
  current: Snapshot,
  previous: Snapshot | undefined,
  collectedAt: Date,
): AvailableOverview {
  return {
    status: 'available',
    collectedAt: collectedAt.toISOString(),
    uptimeSeconds: current.uptimeSeconds ?? null,
    load: current.load ?? null,
    cpu: {
      usagePercent: cpuPercent(current, previous),
      cores: current.cores ?? null,
    },
    memory: current.memory ?? null,
    disk: current.disk ?? null,
    network: networkSpeed(current, previous),
    services: registeredServices.map(({ id, name, unit }) => {
      const reading = current.services.find((item) => item.unit === unit);
      const state = toState(reading);
      return {
        id,
        name,
        state,
        runningSince:
          state === 'running' && reading && reading.sinceSeconds > 0
            ? new Date(reading.sinceSeconds * 1000).toISOString()
            : null,
      };
    }),
  };
}
