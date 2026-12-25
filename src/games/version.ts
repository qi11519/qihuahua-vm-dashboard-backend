import type { GameVersionReading } from '../monitoring/snapshot.js';

/** Admin only: visitors should not learn that a server is out of date. */
export interface GameVersion {
  /** When the installed version was put on the VM. */
  installedAt: string | null;
  /** When the newest version came out. */
  releasedAt: string | null;
  checkedAt: string;
  /** Null when the last check is too old to trust. */
  updateAvailable: boolean | null;
}

/** The VM asks every 6 hours. */
const STALE_AFTER_SECONDS = 26 * 3_600;

const toIso = (seconds: number) =>
  seconds > 0 ? new Date(seconds * 1000).toISOString() : null;

/** Null before the VM asks Steam. */
export function buildGameVersion(
  reading: GameVersionReading | undefined,
  now: Date,
): GameVersion | null {
  if (!reading) return null;
  const age = now.getTime() / 1000 - reading.checkedAtSeconds;
  return {
    installedAt: toIso(reading.installedAtSeconds),
    releasedAt: toIso(reading.releasedAtSeconds),
    checkedAt: new Date(reading.checkedAtSeconds * 1000).toISOString(),
    // Right after an update, the last check can still name an older build.
    updateAvailable:
      age < STALE_AFTER_SECONDS
        ? reading.newestBuild > reading.installedBuild
        : null,
  };
}
