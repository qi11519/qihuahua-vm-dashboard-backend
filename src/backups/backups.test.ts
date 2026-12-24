import { describe, expect, it } from 'vitest';
import { parseSnapshot } from '../monitoring/snapshot.js';
import { buildBackups } from './backups.js';

const HOUR = 3_600;
const NOW = 1_766_580_000;

function corekeeper(line?: string) {
  const snapshot = parseSnapshot(line ? [`backup corekeeper ${line}`] : []);
  return buildBackups(snapshot, new Date(NOW * 1000))[0];
}

describe('backups', () => {
  it('describes a recent backup', () => {
    expect(corekeeper(`${NOW - HOUR} 1700000 0`)).toEqual({
      id: 'corekeeper',
      name: 'Core Keeper world',
      state: 'ok',
      savedAt: new Date((NOW - HOUR) * 1000).toISOString(),
      sizeBytes: 1700000,
    });
  });

  it('notices late, failed and missing backups', () => {
    expect(corekeeper(`${NOW - 8 * HOUR} 1 0`)?.state).toBe('late');
    expect(corekeeper(`${NOW - HOUR} 1 ${NOW - 60}`)?.state).toBe('failed');
    expect(corekeeper(`0 0 ${NOW}`)?.state).toBe('failed');
    expect(corekeeper('0 0 0')).toMatchObject({ state: 'none', savedAt: null });
  });

  it('recovers once a later backup works', () => {
    expect(corekeeper(`${NOW - 60} 1 ${NOW - HOUR}`)?.state).toBe('ok');
  });

  it('says unknown when there is no reading', () => {
    expect(corekeeper()?.state).toBe('unknown');
    expect(corekeeper('broken')?.state).toBe('unknown');
  });
});
