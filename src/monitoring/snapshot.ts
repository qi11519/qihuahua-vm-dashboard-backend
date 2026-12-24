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
}

/** Zero means it has not happened yet. */
export interface BackupReading {
  savedAtSeconds: number;
  sizeBytes: number;
  failedAtSeconds: number;
}

export interface GameReading {
  /** CPU time used since the service started. */
  cpuMicroseconds?: number;
  /** Memory held by the game itself, without file cache. */
  memoryBytes?: number;
  /** Missing when the player list could not be read. */
  players?: string[];
  savedAtSeconds?: number;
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
  const snapshot: Snapshot = { services: [], games: {}, backups: {} };

  for (const line of lines) {
    if (/^(usage|players|player|world|log|log-start) /.test(line)) {
      readGameLine(line, snapshot.games);
      continue;
    }
    const [name, ...values] = line.trim().split(/\s+/);

    if (name === 'service') {
      const [unit, load, active, since] = values;
      if (unit && load && active) {
        const sinceSeconds = Number(since) || 0;
        snapshot.services.push({ unit, load, active, sinceSeconds });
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
