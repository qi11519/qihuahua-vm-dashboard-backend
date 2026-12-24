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

export function parseSnapshot(lines: string[]): Snapshot {
  const snapshot: Snapshot = { services: [] };

  for (const line of lines) {
    const [name, ...values] = line.trim().split(/\s+/);

    if (name === 'service') {
      const [unit, load, active, since] = values;
      if (unit && load && active) {
        const sinceSeconds = Number(since) || 0;
        snapshot.services.push({ unit, load, active, sinceSeconds });
      }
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
