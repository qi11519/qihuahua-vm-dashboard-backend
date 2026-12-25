import { describe, expect, it } from 'vitest';
import { buildResources } from './resources.js';
import { parseSnapshot } from './snapshot.js';

describe('service resources', () => {
  it('sorts by memory and works out CPU from two readings', () => {
    const before = parseSnapshot([
      'uptime 100',
      'cores 4',
      'resource 1000000 500 20 corekeeper.service',
      'resource 9000000 100 10 cron.service',
    ]);
    const after = parseSnapshot([
      'uptime 105',
      'cores 4',
      'resource 9000000 100 10 cron.service',
      'resource 3000000 600 30 corekeeper.service',
      'resource broken 1 1 other.service',
    ]);
    expect(buildResources(before, undefined)[0]?.cpuPercent).toBeNull();
    expect(buildResources(after, before)).toEqual([
      {
        id: 'corekeeper.service',
        name: 'Core Keeper',
        cpuPercent: 10,
        memoryBytes: 600,
        cacheBytes: 30,
      },
      {
        id: 'cron.service',
        name: 'cron',
        cpuPercent: 0,
        memoryBytes: 100,
        cacheBytes: 10,
      },
    ]);
  });
});
