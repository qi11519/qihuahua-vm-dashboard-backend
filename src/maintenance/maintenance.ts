import type { Snapshot } from '../monitoring/snapshot.js';

/** Shown to visitors too. "planned" means updates are waiting for the next run. */
export type Maintenance =
  { state: 'running'; at: string } | { state: 'planned'; at: string };

export const maintenanceOutcomes = [
  'done',
  'postponed',
  'backup-failed',
  'game-failed',
  'failed',
] as const;
export type MaintenanceOutcome = (typeof maintenanceOutcomes)[number];

/** Admin only. */
export interface Updates {
  /** Null when the last check is too old to trust. */
  waiting: number | null;
  checkedAt: string;
  rebootRequired: boolean;
  last: {
    startedAt: string;
    finishedAt: string;
    outcome: MaintenanceOutcome;
  } | null;
}

const DAY_MS = 86_400_000;
/** 6:00am in Malaysia, as set by vm-tools/setup-maintenance.sh. */
const RUNS_AT_UTC_HOUR = 22;
/** The VM checks at least once a day. */
const CHECK_STALE_AFTER_SECONDS = 26 * 3_600;

const toIso = (seconds: number) => new Date(seconds * 1000).toISOString();

export function nextRun(now: Date): Date {
  const next = new Date(now);
  next.setUTCHours(RUNS_AT_UTC_HOUR, 0, 0, 0);
  return next > now ? next : new Date(next.getTime() + DAY_MS);
}

function trustedWaiting({ updates }: Snapshot, now: Date): number | null {
  if (!updates) return null;
  const age = now.getTime() / 1000 - updates.checkedAtSeconds;
  return age < CHECK_STALE_AFTER_SECONDS ? updates.waiting : null;
}

export function buildMaintenance(
  snapshot: Snapshot,
  now: Date,
): Maintenance | null {
  const since = snapshot.maintenance.runningSinceSeconds;
  if (since) return { state: 'running', at: toIso(since) };
  return trustedWaiting(snapshot, now)
    ? { state: 'planned', at: nextRun(now).toISOString() }
    : null;
}

/** Null before the maintenance is set up. */
export function buildUpdates(snapshot: Snapshot, now: Date): Updates | null {
  const { updates, maintenance } = snapshot;
  if (!updates) return null;
  const { last } = maintenance;
  return {
    waiting: trustedWaiting(snapshot, now),
    checkedAt: toIso(updates.checkedAtSeconds),
    rebootRequired: updates.rebootRequired,
    last: last
      ? {
          startedAt: toIso(last.startedAtSeconds),
          finishedAt: toIso(last.finishedAtSeconds),
          outcome: last.outcome,
        }
      : null,
  };
}
