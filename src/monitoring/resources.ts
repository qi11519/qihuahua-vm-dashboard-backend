import type { Snapshot } from './snapshot.js';

/** What one service uses. Private: admin only. */
export interface ResourceUse {
  id: string;
  name: string;
  /** Share of the whole server's CPU, or null until there are two readings. */
  cpuPercent: number | null;
  /** Memory it needs, without file cache. */
  memoryBytes: number;
  /** File cache, which Linux frees by itself when memory is needed. */
  cacheBytes: number;
}

const names: Record<string, string> = {
  'corekeeper.service': 'Core Keeper',
  'postgresql@16-main.service': 'PostgreSQL',
  'dashboard-backend': 'Dashboard backend',
  'nginx.service': 'Nginx (website)',
  'docker.service': 'Docker',
  'containerd.service': 'Docker containers service',
  'ssh.service': 'SSH',
  'user.slice': 'Login sessions',
};

export function buildResources(
  current: Snapshot,
  previous: Snapshot | undefined,
): ResourceUse[] {
  const seconds =
    (current.uptimeSeconds ?? 0) - (previous?.uptimeSeconds ?? Infinity);

  function cpuPercent(unit: string, now: number): number | null {
    const before = previous?.resources[unit]?.cpuMicroseconds;
    if (before === undefined || now < before) return null;
    if (seconds <= 0 || !current.cores) return null;
    return ((now - before) / 1e6 / seconds / current.cores) * 100;
  }

  return Object.entries(current.resources)
    .map(([unit, { cpuMicroseconds, memoryBytes, cacheBytes }]) => ({
      id: unit,
      name: names[unit] ?? unit.replace(/\.(service|scope)$/, ''),
      cpuPercent: cpuPercent(unit, cpuMicroseconds),
      memoryBytes,
      cacheBytes,
    }))
    .sort((a, b) => b.memoryBytes - a.memoryBytes);
}
