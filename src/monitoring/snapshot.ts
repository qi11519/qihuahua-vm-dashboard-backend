import {
  maintenanceOutcomes,
  type MaintenanceOutcome,
} from '../maintenance/maintenance.js';

/** One reading from server/vm-monitor.sh. Missing values stay undefined. */
export interface Snapshot {
  uptimeSeconds?: number;
  load?: [number, number, number];
  cores?: number;
  /** Total CPU time since boot, in clock ticks. */
  cpu?: { busy: number; idle: number };
  memory?: { totalBytes: number; availableBytes: number; cacheBytes: number };
  disk?: { totalBytes: number; usedBytes: number; availableBytes: number };
  /** Total traffic since boot. */
  network?: { receivedBytes: number; sentBytes: number };
  services: ServiceReading[];
  /** Extra details for game servers, by service name. */
  games: Record<string, GameReading>;
  /** Backup results, by backup name. */
  backups: Record<string, BackupReading>;
  /** Missing before the maintenance is set up. */
  updates?: {
    waiting: number;
    checkedAtSeconds: number;
    rebootRequired: boolean;
  };
  maintenance: {
    runningSinceSeconds?: number;
    last?: TimeSpan & { outcome: MaintenanceOutcome };
  };
  /** When software was recently updated on the VM. */
  updateRuns: TimeSpan[];
  /** What each service uses, by unit name. */
  resources: Record<string, ResourceReading>;
  /** Missing before the VM shares it. */
  docker?: {
    checkedAtSeconds: number;
    version: string;
    containers: ContainerReading[];
  };
}

export interface ContainerReading {
  name: string;
  /** Docker's own word, such as "running" or "exited". */
  status: string;
  /** Zero means it has not happened yet. */
  startedSeconds: number;
  stoppedSeconds: number;
  restarts: number;
  exitCode: number;
  builtSeconds: number;
  id: string;
  image: string;
}

export interface TimeSpan {
  startedAtSeconds: number;
  finishedAtSeconds: number;
}

export interface ResourceReading {
  /** CPU time used since it started. */
  cpuMicroseconds: number;
  memoryBytes: number;
  cacheBytes: number;
}

/** Zero means it has not happened yet. */
export interface BackupReading {
  savedAtSeconds: number;
  sizeBytes: number;
  failedAtSeconds: number;
}

/** Why nobody can join although the service is on. */
export const gameProblems = ['steam', 'closed'] as const;
export type GameProblem = (typeof gameProblems)[number];

export interface WorldBackup {
  /** When it was made, such as 20261225T075645Z. */
  id: string;
  savedAt: string;
  sizeBytes: number;
}

const BACKUP_ID = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/;

function readWorldBackup(text: string): WorldBackup | undefined {
  const [id = '', size = ''] = text.split(' ');
  const [sizeBytes] = readNumbers([size], 1) ?? [];
  const time = Date.parse(id.replace(BACKUP_ID, '$1-$2-$3T$4:$5:$6Z'));
  if (!BACKUP_ID.test(id) || Number.isNaN(time) || !sizeBytes) return undefined;
  return { id, savedAt: new Date(time).toISOString(), sizeBytes };
}

export interface GameVersionReading {
  installedBuild: number;
  installedAtSeconds: number;
  newestBuild: number;
  releasedAtSeconds: number;
  checkedAtSeconds: number;
}

export interface GameReading {
  /** CPU time used since the service started. */
  cpuMicroseconds?: number;
  /** Memory held by the game itself, without file cache. */
  memoryBytes?: number;
  /** Missing when the player list could not be read. */
  players?: string[];
  savedAtSeconds?: number;
  /** Backups of the world on the VM, newest first. */
  worldBackups?: WorldBackup[];
  /** Missing before the VM asks Steam. */
  version?: GameVersionReading;
  /** The latest daily restart. Missing before the first one. */
  dailyRestart?: TimeSpan;
  /** Set while the service is on but nobody can join. */
  problem?: { reason: GameProblem; sinceSeconds: number };
  /** New lines from the game's own log. */
  logLines?: string[];
  /** True when the lines start over instead of following earlier ones. */
  logRestarted?: boolean;
}

export interface ServiceReading {
  unit: string;
  load: string;
  active: string;
  sinceSeconds: number;
  /** When it last stopped running, or 0 if it has not since the VM started. */
  stoppedSeconds: number;
  /** How often the VM restarted it by itself after it ended unexpectedly. */
  restarts: number;
}

function readNumbers(values: string[], count: number): number[] | undefined {
  if (values.length !== count) return undefined;
  const numbers = values.map((value) =>
    /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN,
  );
  return numbers.every(Number.isFinite) ? numbers : undefined;
}

const MAX_PLAYERS = 100;

function readGameLine(line: string, games: Snapshot['games']): void {
  const [, name, unit, rest = ''] = /^([\w-]+) (\S+) ?(.*)$/.exec(line) ?? [];
  if (!unit) return;
  const game = (games[unit] ??= {});

  if (name === 'players') {
    game.players = [];
  } else if (name === 'player') {
    // Players choose their own names, so treat them as plain text only.
    const player = rest.trim();
    if (player && game.players && game.players.length < MAX_PLAYERS) {
      game.players.push(player);
    }
  } else if (name === 'log') {
    (game.logLines ??= []).push(rest);
  } else if (name === 'log-start') {
    game.logRestarted = true;
  } else if (name === 'problem') {
    const [word, since = ''] = rest.split(' ');
    const reason = gameProblems.find((item) => item === word);
    const [sinceSeconds] = readNumbers([since], 1) ?? [];
    if (reason && sinceSeconds) game.problem = { reason, sinceSeconds };
  } else if (name === 'game-version') {
    const [installed, installedAt, newest, released, checked] =
      readNumbers(rest.split(' '), 5) ?? [];
    if (!installed || !newest || !checked) return;
    game.version = {
      installedBuild: installed,
      installedAtSeconds: installedAt ?? 0,
      newestBuild: newest,
      releasedAtSeconds: released ?? 0,
      checkedAtSeconds: checked,
    };
  } else if (name === 'daily-restart') {
    const [started, finished] = readNumbers(rest.split(' '), 2) ?? [];
    if (!started || !finished) return;
    game.dailyRestart = {
      startedAtSeconds: started,
      finishedAtSeconds: finished,
    };
  } else if (name === 'world-backup') {
    const backup = readWorldBackup(rest);
    if (backup) (game.worldBackups ??= []).push(backup);
  } else if (name === 'world') {
    const [savedAt] = readNumbers([rest], 1) ?? [];
    if (savedAt !== undefined) game.savedAtSeconds = savedAt;
  } else {
    const [cpu, memory] = readNumbers(rest.split(' '), 2) ?? [];
    if (cpu === undefined || memory === undefined) return;
    game.cpuMicroseconds = cpu;
    game.memoryBytes = memory;
  }
}

export function parseSnapshot(lines: string[]): Snapshot {
  const snapshot: Snapshot = {
    services: [],
    games: {},
    backups: {},
    maintenance: {},
    updateRuns: [],
    resources: {},
  };

  for (const line of lines) {
    if (
      /^(usage|players|player|problem|world|world-backup|daily-restart|game-version|log|log-start) /.test(
        line,
      )
    ) {
      readGameLine(line, snapshot.games);
      continue;
    }
    const [name, ...values] = line.trim().split(/\s+/);

    if (name === 'service') {
      const [unit, load, active, since, stopped, restarts] = values;
      if (unit && load && active) {
        snapshot.services.push({
          unit,
          load,
          active,
          sinceSeconds: Number(since) || 0,
          stoppedSeconds: Number(stopped) || 0,
          restarts: Number(restarts) || 0,
        });
      }
      continue;
    }

    if (name === 'backup') {
      const [id, ...numbers] = values;
      const [saved, size, failed] = readNumbers(numbers, 3) ?? [];
      if (!id || saved === undefined) continue;
      snapshot.backups[id] = {
        savedAtSeconds: saved,
        sizeBytes: size ?? 0,
        failedAtSeconds: failed ?? 0,
      };
      continue;
    }

    if (name === 'resource') {
      const [cpu, memory, cache] = readNumbers(values.slice(0, 3), 3) ?? [];
      const unit = values[3];
      if (!unit || cpu === undefined) continue;
      snapshot.resources[unit] = {
        cpuMicroseconds: cpu,
        memoryBytes: memory ?? 0,
        cacheBytes: cache ?? 0,
      };
      continue;
    }

    if (name === 'docker') {
      const [checked = '', version] = values;
      const [checkedAtSeconds] = readNumbers([checked], 1) ?? [];
      if (!checkedAtSeconds || !version) continue;
      snapshot.docker = { checkedAtSeconds, version, containers: [] };
      continue;
    }

    if (name === 'container') {
      const [container, status, ...rest] = values;
      const [started = 0, stopped = 0, restarts = 0, exitCode = 0, built = 0] =
        readNumbers(rest.slice(0, 5), 5) ?? [];
      const [id, image] = rest.slice(5);
      if (!container || !status || !id || !image) continue;
      snapshot.docker?.containers.push({
        name: container,
        status,
        startedSeconds: started,
        stoppedSeconds: stopped,
        restarts,
        exitCode,
        builtSeconds: built,
        id,
        image,
      });
      continue;
    }

    if (name === 'updates') {
      const [waiting, checked, reboot] = readNumbers(values, 3) ?? [];
      if (waiting === undefined || checked === undefined) continue;
      snapshot.updates = {
        waiting,
        checkedAtSeconds: checked,
        rebootRequired: reboot === 1,
      };
      continue;
    }

    if (name === 'maintenance') {
      const [since] = readNumbers(values, 1) ?? [];
      if (since) snapshot.maintenance.runningSinceSeconds = since;
      continue;
    }

    if (name === 'maintenance-last' || name === 'update-run') {
      const [started, finished] = readNumbers(values.slice(0, 2), 2) ?? [];
      if (started === undefined || finished === undefined) continue;
      const span = { startedAtSeconds: started, finishedAtSeconds: finished };
      if (name === 'update-run') {
        snapshot.updateRuns.push(span);
        continue;
      }
      const outcome = maintenanceOutcomes.find((item) => item === values[2]);
      if (outcome) snapshot.maintenance.last = { ...span, outcome };
      continue;
    }

    if (name === 'uptime' || name === 'cores') {
      const [value] = readNumbers(values, 1) ?? [];
      if (value === undefined) continue;
      if (name === 'uptime') snapshot.uptimeSeconds = value;
      else snapshot.cores = value;
    } else if (name === 'cpu' || name === 'network') {
      const [first, second] = readNumbers(values, 2) ?? [];
      if (first === undefined || second === undefined) continue;
      if (name === 'cpu') snapshot.cpu = { busy: first, idle: second };
      else snapshot.network = { receivedBytes: first, sentBytes: second };
    } else if (name === 'load' || name === 'memory' || name === 'disk') {
      const [a, b, c] = readNumbers(values, 3) ?? [];
      if (a === undefined || b === undefined || c === undefined) continue;
      if (name === 'load') {
        snapshot.load = [a, b, c];
      } else if (name === 'memory') {
        snapshot.memory = {
          totalBytes: a * 1024,
          availableBytes: b * 1024,
          cacheBytes: c * 1024,
        };
      } else {
        snapshot.disk = { totalBytes: a, usedBytes: b, availableBytes: c };
      }
    }
  }

  return snapshot;
}
