import type { Maintenance } from '../maintenance/maintenance.js';
import { toState, type ServiceState } from '../monitoring/service-state.js';
import type { Snapshot } from '../monitoring/snapshot.js';

/** "not-joinable" means the service is on, but the game did not load. */
export type GameState = ServiceState | 'not-joinable';

/** Values are null when they could not be measured, never zero. */
export interface GameServer {
  id: string;
  name: string;
  state: GameState;
  runningSince: string | null;
  /** Share of the whole server's CPU, from 0 to 100. */
  cpuPercent: number | null;
  memoryBytes: number | null;
  players: string[] | null;
  lastSavedAt: string | null;
}

export type GameServers =
  | {
      status: 'available';
      collectedAt: string;
      /** Applies to every game server. Null when nothing is planned. */
      maintenance: Maintenance | null;
      servers: GameServer[];
    }
  | { status: 'unavailable' };

/** Only games listed here are ever shown. */
const registeredGames = [
  { id: 'corekeeper', name: 'Core Keeper', unit: 'corekeeper' },
];

export function listGames(): { id: string; name: string }[] {
  return registeredGames.map(({ id, name }) => ({ id, name }));
}

export function isRegisteredGame(id: string): boolean {
  return registeredGames.some((game) => game.id === id);
}

const offStates: GameState[] = ['stopped', 'failed', 'not-installed'];

/**
 * Only one game server may be on at a time, to save memory. An unknown state
 * counts as on, so that two are never started by mistake.
 */
export function otherGamesOn(servers: GameServer[], id: string): string[] {
  return servers
    .filter((game) => game.id !== id && !offStates.includes(game.state))
    .map((game) => game.id);
}

function toIso(seconds: number | undefined): string | null {
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

function cpuPercent(
  unit: string,
  current: Snapshot,
  previous?: Snapshot,
): number | null {
  const now = current.games[unit]?.cpuMicroseconds;
  const before = previous?.games[unit]?.cpuMicroseconds;
  const seconds = (current.uptimeSeconds ?? 0) - (previous?.uptimeSeconds ?? 0);
  if (now === undefined || before === undefined || !current.cores) return null;
  if (now < before || seconds <= 0) return null;
  return ((now - before) / 1e6 / seconds / current.cores) * 100;
}

export function buildGameServers(
  current: Snapshot,
  previous: Snapshot | undefined,
): GameServer[] {
  return registeredGames.map(({ id, name, unit }) => {
    const service = current.services.find((item) => item.unit === unit);
    const reading = current.games[unit];
    const serviceState = toState(service);
    const state: GameState =
      serviceState === 'running' && reading?.problem
        ? 'not-joinable'
        : serviceState;
    const isRunning = state === 'running';
    return {
      id,
      name,
      state,
      runningSince: isRunning ? toIso(service?.sinceSeconds) : null,
      cpuPercent: isRunning ? cpuPercent(unit, current, previous) : null,
      memoryBytes: (isRunning && reading?.memoryBytes) || null,
      players: (isRunning && reading?.players) || null,
      lastSavedAt: toIso(reading?.savedAtSeconds),
    };
  });
}
