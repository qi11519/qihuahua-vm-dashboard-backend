import type { ServiceReading, Snapshot } from '../monitoring/snapshot.js';
import type {
  OutageRecord,
  OutageStore,
  OutageTarget,
  RecordedCause,
} from './outage.store.js';

const BEAT_EVERY_MS = 10_000;

/** The website is only files, so it is up whenever Nginx is. */
const watched: { target: OutageTarget; unit: string }[] = [
  { target: 'corekeeper', unit: 'corekeeper' },
  { target: 'website', unit: 'nginx' },
];

const toDate = (seconds: number) => new Date(seconds * 1000);

/** Maintenance or a software update that was going on at that moment. */
function causeAt(
  seconds: number,
  { maintenance, updateRuns }: Snapshot,
): RecordedCause | undefined {
  const { runningSinceSeconds: since, last } = maintenance;
  if (since && seconds >= since) return 'maintenance';
  if (
    last &&
    last.outcome !== 'postponed' &&
    seconds >= last.startedAtSeconds &&
    seconds <= last.finishedAtSeconds
  ) {
    return 'maintenance';
  }
  // Ubuntu restarts programs shortly after installing.
  return updateRuns.some(
    (run) =>
      seconds >= run.startedAtSeconds && seconds <= run.finishedAtSeconds + 300,
  )
    ? 'updates'
    : undefined;
}

function serviceOutage(
  target: OutageTarget,
  reading: ServiceReading,
  snapshot: Snapshot,
): OutageRecord | undefined {
  const { active, sinceSeconds, stoppedSeconds, restarts } = reading;
  if (!stoppedSeconds) return undefined;
  const isUp = active === 'active' || active === 'reloading';
  // Up, but the last stop is newer: the reading was taken in between.
  if (isUp !== sinceSeconds >= stoppedSeconds) return undefined;
  const crashed = active === 'failed' || restarts > 0;
  return {
    target,
    startedAt: toDate(stoppedSeconds),
    endedAt: isUp ? toDate(sinceSeconds) : null,
    cause: causeAt(stoppedSeconds, snapshot) ?? (crashed ? 'crash' : 'unknown'),
  };
}

export interface OutageTracker {
  onReading(snapshot: Snapshot, now?: Date): void;
  /** Remembers that this stop was on purpose. */
  stop(): Promise<void>;
}

export function startOutageTracker(
  store: OutageStore,
  { startedAt, build }: { startedAt: Date; build: string },
): OutageTracker {
  let registered = false;
  let stopped = false;
  let ownOutage: OutageRecord | null = null;
  /** The last moment the VM was known to be up. */
  let vmSeenAt: Date | undefined;
  const saved = new Map<string, string>();
  let queue: Promise<void> = Promise.resolve();
  let reported = false;

  function enqueue(work: () => Promise<void>, onFailure?: () => void): void {
    queue = queue.then(work).then(
      () => {
        reported = false;
      },
      (error: unknown) => {
        onFailure?.();
        // Once per problem, or it would repeat every few seconds.
        if (!reported) {
          console.error(
            'Could not save outage history:',
            error instanceof Error ? error.message : 'unknown error',
          );
        }
        reported = true;
      },
    );
  }

  /** Saves only when something changed since the last reading. */
  function saveOnce(key: string, value: string, work: () => Promise<void>) {
    if (saved.get(key) === value) return;
    saved.set(key, value);
    enqueue(work, () => saved.delete(key));
  }

  function beat(): void {
    enqueue(async () => {
      if (stopped) return;
      if (registered) {
        await store.beat(false);
        return;
      }
      ownOutage = await store.registerStart(startedAt, build);
      vmSeenAt = ownOutage?.startedAt;
      registered = true;
    });
  }

  beat();
  const timer = setInterval(beat, BEAT_EVERY_MS);

  return {
    onReading(snapshot, now = new Date()) {
      if (!registered || stopped) return;

      if (snapshot.uptimeSeconds !== undefined) {
        const bootedAt = new Date(
          now.getTime() - snapshot.uptimeSeconds * 1000,
        );
        if (vmSeenAt && bootedAt > vmSeenAt) {
          const outage: OutageRecord = {
            target: 'vm',
            startedAt: vmSeenAt,
            endedAt: bootedAt,
            cause: 'reboot',
          };
          enqueue(() => store.record(outage));
        }
        vmSeenAt = now;
      }

      if (ownOutage && ownOutage.cause !== 'release') {
        const outage = ownOutage;
        const cause = causeAt(outage.startedAt.getTime() / 1000, snapshot);
        if (cause) enqueue(() => store.record({ ...outage, cause }));
      }
      ownOutage = null;

      for (const { target, unit } of watched) {
        const reading = snapshot.services.find((item) => item.unit === unit);
        if (!reading) continue;
        const { active, sinceSeconds } = reading;
        const outage = serviceOutage(target, reading, snapshot);
        if (outage) {
          saveOnce(target, JSON.stringify(outage), () => store.record(outage));
        }
        if (active === 'active' && sinceSeconds > 0) {
          saveOnce(`${target} up`, String(sinceSeconds), () =>
            store.closeOpen(target, toDate(sinceSeconds)),
          );
        }
      }
    },

    async stop() {
      stopped = true;
      clearInterval(timer);
      if (registered) enqueue(() => store.beat(true));
      await queue;
    },
  };
}
