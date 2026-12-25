import { describe, expect, it } from 'vitest';
import { buildResources } from '../monitoring/resources.js';
import { parseSnapshot } from '../monitoring/snapshot.js';
import { buildDocker } from './docker.js';

const read = (lines: string[]) => {
  const snapshot = parseSnapshot(lines);
  return buildDocker(snapshot, buildResources(snapshot, undefined));
};

describe('docker details', () => {
  it('are null before the VM shares them', () => {
    expect(read(['uptime 5'])).toBeNull();
    // Without the line that says when it was checked, nothing is trusted.
    expect(read(['container a running 1 0 0 0 1 abc image'])).toBeNull();
  });

  it('match each container with what it uses', () => {
    const details = read([
      'resource 1 700 1 dashboard-backend',
      'resource 1 300 1 docker-abc.scope',
      'docker 1766650000 28.2.2',
      'container dashboard-backend running 1766640000 0 2 0 1766630000 fff dashboard-backend:current',
      'container other running 1766640000 0 0 0 1766630000 abc other:1',
    ]);
    expect(details?.version).toBe('28.2.2');
    expect(details?.checkedAt).toBe('2025-12-25T08:06:40.000Z');
    expect(details?.containers[0]).toEqual({
      name: 'dashboard-backend',
      image: 'dashboard-backend:current',
      state: 'running',
      runningSince: '2025-12-25T05:20:00.000Z',
      stoppedAt: null,
      restarts: 2,
      builtAt: '2025-12-25T02:33:20.000Z',
      cpuPercent: null,
      memoryBytes: 700,
    });
    expect(details?.containers[1]?.memoryBytes).toBe(300);
    // The internal ID stays on the backend.
    expect(JSON.stringify(details)).not.toContain('fff');
  });

  it.each([
    ['exited', 0, 'stopped'],
    ['exited', 143, 'stopped'],
    ['exited', 1, 'failed'],
    ['restarting', 1, 'changing'],
    ['new-word', 0, 'unknown'],
  ])('show %s with code %i as %s', (status, code, state) => {
    const container = read([
      'docker 1766650000 28.2.2',
      `container a ${status} 1766640000 1766641000 0 ${code} 0 abc a:1`,
    ])?.containers[0];
    expect(container).toMatchObject({
      state,
      runningSince: null,
      stoppedAt: '2025-12-25T05:36:40.000Z',
      builtAt: null,
      memoryBytes: null,
    });
  });
});
