import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { buildBackups, type Backup } from '../backups/backups.js';
import type { Env } from '../config/env.js';
import { buildDocker, type DockerDetails } from '../docker/docker.js';
import {
  buildGameServers,
  isRegisteredGame,
  type GameServer,
  type GameServers,
} from '../games/games.js';
import { buildGameVersion, type GameVersion } from '../games/version.js';
import { createLogBuffer, type LogBuffer } from '../logs/log-buffer.js';
import {
  buildMaintenance,
  buildUpdates,
  type Updates,
} from '../maintenance/maintenance.js';
import {
  buildOverview,
  type AvailableOverview,
  type Overview,
} from './overview.js';
import { buildResources, type ResourceUse } from './resources.js';
import { parseSnapshot, type Snapshot, type WorldBackup } from './snapshot.js';
import type { TrafficCounter } from './traffic.store.js';

export interface Monitor {
  getOverview(): Overview;
  getGameServers(): GameServers;
  /** Empty until the game's log has been read. Private: admin only. */
  getGameLog(gameId: string): Pick<LogBuffer, 'read'>;
  /** Null while there are no readings. Private: admin only. */
  getBackups(): Backup[] | null;
  /** Newest first. Null while there are no readings. Admin only. */
  getWorldBackups(gameId: string): WorldBackup[] | null;
  /** Null without readings, or before the VM asks Steam. Admin only. */
  getGameVersion(gameId: string): GameVersion | null;
  /** What each service uses. Null while there are no readings. Admin only. */
  getResources(): ResourceUse[] | null;
  /** Null without readings, or before the VM shares it. Admin only. */
  getDocker(): DockerDetails | null;
  /** Null without readings, or before maintenance is set up. Admin only. */
  getUpdates(): Updates | null;
  stop(): void;
}

export interface MonitorCommand {
  file: string;
  args: string[];
}

/** Readings arrive every 5 seconds; after this long they are out of date. */
const STALE_AFTER_MS = 20_000;
const MAX_SNAPSHOT_LINES = 500;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 60_000;

/** The command is fixed by settings. Nothing from a request reaches it. */
export function monitorCommand(env: Env): MonitorCommand | undefined {
  switch (env.MONITOR_SOURCE) {
    case 'off':
      return undefined;
    case 'local':
      return { file: '/usr/local/sbin/vm-monitor', args: [] };
    case 'ssh':
      return {
        file: 'ssh',
        args: [
          '-T',
          '-o',
          'BatchMode=yes',
          '-o',
          'ConnectTimeout=10',
          '-o',
          'ServerAliveInterval=15',
          '-o',
          'ServerAliveCountMax=2',
          env.MONITOR_SSH_HOST,
        ],
      };
  }
}

export type OnReading = (
  overview: AvailableOverview,
  games: GameServer[],
  traffic: TrafficCounter | undefined,
  snapshot: Snapshot,
) => void;

function trafficCounter(
  { network, uptimeSeconds }: Snapshot,
  at: Date,
): TrafficCounter | undefined {
  if (!network || uptimeSeconds === undefined) return undefined;
  const bootedAt = new Date(at.getTime() - uptimeSeconds * 1000);
  return { at, bootedAt, ...network };
}

/** Hides IP addresses and long account numbers. */
function hideIdentifiers(line: string): string {
  return line
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[address]')
    .replace(/\d{15,}/g, '[id]');
}

export function startMonitor(
  command: MonitorCommand | undefined,
  onReading?: OnReading,
): Monitor {
  let child: ChildProcess | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let retryDelay = FIRST_RETRY_MS;
  let stopped = false;
  let previous: Snapshot | undefined;
  let latest:
    | {
        snapshot: Snapshot;
        overview: AvailableOverview;
        games: GameServer[];
        resources: ResourceUse[];
        receivedAt: number;
      }
    | undefined;

  const gameLogs = new Map<string, LogBuffer>();

  function gameLog(gameId: string): LogBuffer {
    let log = gameLogs.get(gameId);
    if (!log) {
      log = createLogBuffer();
      gameLogs.set(gameId, log);
    }
    return log;
  }

  function keepGameLogs({ games }: Snapshot): void {
    for (const [id, { logLines, logRestarted }] of Object.entries(games)) {
      if (!isRegisteredGame(id)) continue;
      if (logRestarted) gameLogs.delete(id);
      for (const line of logLines ?? []) {
        gameLog(id).add('info', hideIdentifiers(line));
      }
    }
  }

  function handleSnapshot(lines: string[]): void {
    const snapshot = parseSnapshot(lines);
    const now = new Date();
    const overview = buildOverview(snapshot, previous, now);
    const games = buildGameServers(snapshot, previous);
    const resources = buildResources(snapshot, previous);
    latest = {
      snapshot,
      overview,
      games,
      resources,
      receivedAt: now.getTime(),
    };
    onReading?.(overview, games, trafficCounter(snapshot, now), snapshot);
    keepGameLogs(snapshot);
    if (!previous) console.log('VM monitor connected.');
    previous = snapshot;
    retryDelay = FIRST_RETRY_MS;
  }

  function connect({ file, args }: MonitorCommand): void {
    let lines: string[] | undefined;
    let ended = false;
    previous = undefined;

    const current = spawn(file, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    child = current;

    createInterface({ input: current.stdout }).on('line', (line) => {
      if (line === 'begin') {
        lines = [];
      } else if (line === 'end') {
        if (lines) handleSnapshot(lines);
        lines = undefined;
      } else if (lines && lines.length < MAX_SNAPSHOT_LINES) {
        lines.push(line);
      }
    });

    const onEnd = (reason: string) => {
      if (ended || stopped) return;
      ended = true;
      console.error(
        `VM monitor stopped (${reason}). Retrying in ${retryDelay / 1000}s.`,
      );
      retryTimer = setTimeout(() => connect({ file, args }), retryDelay);
      retryDelay = Math.min(retryDelay * 2, LONGEST_RETRY_MS);
    };
    current.on('error', (error) => onEnd(error.message));
    current.on('close', (code) => onEnd(`exit code ${code}`));
  }

  if (command) connect(command);

  function fresh() {
    return latest && Date.now() - latest.receivedAt < STALE_AFTER_MS
      ? latest
      : undefined;
  }

  return {
    getOverview() {
      return fresh()?.overview ?? { status: 'unavailable' };
    },
    getGameServers() {
      const reading = fresh();
      if (!reading) return { status: 'unavailable' };
      const { collectedAt } = reading.overview;
      return {
        status: 'available',
        collectedAt,
        maintenance: buildMaintenance(reading.snapshot, new Date()),
        servers: reading.games,
      };
    },
    getGameLog: gameLog,
    getBackups() {
      const reading = fresh();
      return reading ? buildBackups(reading.snapshot, new Date()) : null;
    },
    getWorldBackups(gameId) {
      const reading = fresh();
      if (!reading || !isRegisteredGame(gameId)) return null;
      return reading.snapshot.games[gameId]?.worldBackups ?? [];
    },
    getGameVersion(gameId) {
      const reading = fresh();
      if (!reading || !isRegisteredGame(gameId)) return null;
      return buildGameVersion(
        reading.snapshot.games[gameId]?.version,
        new Date(),
      );
    },
    getResources: () => fresh()?.resources ?? null,
    getDocker() {
      const reading = fresh();
      return reading ? buildDocker(reading.snapshot, reading.resources) : null;
    },
    getUpdates() {
      const reading = fresh();
      return reading ? buildUpdates(reading.snapshot, new Date()) : null;
    },
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      child?.kill();
    },
  };
}
