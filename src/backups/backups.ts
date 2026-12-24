import type { Snapshot } from '../monitoring/snapshot.js';

export type BackupState = 'ok' | 'late' | 'failed' | 'none' | 'unknown';

export interface Backup {
  id: string;
  name: string;
  /** "failed" means the latest try failed; "none" that none exists yet. */
  state: BackupState;
  /** The last good backup. */
  savedAt: string | null;
  sizeBytes: number | null;
}

const HOUR_SECONDS = 3_600;

/** Late means a scheduled backup was missed, with an hour to spare. */
const registeredBackups = [
  { id: 'corekeeper', name: 'Core Keeper world', lateAfterHours: 7 },
  { id: 'dashboard', name: 'Database and settings', lateAfterHours: 25 },
];

export function buildBackups(snapshot: Snapshot, now: Date): Backup[] {
  return registeredBackups.map(({ id, name, lateAfterHours }) => {
    const reading = snapshot.backups[id];
    if (!reading) {
      return { id, name, state: 'unknown', savedAt: null, sizeBytes: null };
    }
    const { savedAtSeconds, sizeBytes, failedAtSeconds } = reading;
    const age = now.getTime() / 1000 - savedAtSeconds;
    let state: BackupState = 'ok';
    if (failedAtSeconds > savedAtSeconds) state = 'failed';
    else if (savedAtSeconds === 0) state = 'none';
    else if (age > lateAfterHours * HOUR_SECONDS) state = 'late';
    return {
      id,
      name,
      state,
      savedAt: savedAtSeconds
        ? new Date(savedAtSeconds * 1000).toISOString()
        : null,
      sizeBytes: savedAtSeconds ? sizeBytes : null,
    };
  });
}
