import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '../monitoring/snapshot.js';
import { buildMaintenance, buildUpdates, nextRun } from './maintenance.js';

const now = new Date('2026-12-25T12:00:00Z');
const seconds = now.getTime() / 1000;

describe('maintenance', () => {
  it('runs next at 6:00am in Malaysia', () => {
    expect(nextRun(now).toISOString()).toBe('2026-12-25T22:00:00.000Z');
    expect(nextRun(new Date('2026-12-25T22:00:00Z')).toISOString()).toBe(
      '2026-12-26T22:00:00.000Z',
    );
  });

  it('is planned only when updates are waiting', () => {
    const build = (...lines: string[]) =>
      buildMaintenance(parseSnapshot(lines), now);
    expect(build(`updates 3 ${seconds - 60} 0`)).toEqual({
      state: 'planned',
      at: '2026-12-25T22:00:00.000Z',
    });
    expect(build(`updates 0 ${seconds - 60} 0`)).toBeNull();
    expect(build()).toBeNull();
    expect(build(`updates 3 ${seconds}`, `maintenance ${seconds}`)).toEqual({
      state: 'running',
      at: now.toISOString(),
    });
  });

  it('does not trust an old check', () => {
    const old = parseSnapshot([
      `updates 3 ${seconds - 30 * 3600} 1`,
      `maintenance-last ${seconds - 90} ${seconds} done`,
    ]);
    expect(buildMaintenance(old, now)).toBeNull();
    expect(buildUpdates(old, now)).toMatchObject({
      waiting: null,
      rebootRequired: true,
      last: { outcome: 'done' },
    });
    expect(buildUpdates(parseSnapshot([]), now)).toBeNull();
  });
});
