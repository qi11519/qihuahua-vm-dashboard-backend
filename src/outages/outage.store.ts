import type { Pool } from 'pg';

export type OutageTarget = 'vm' | 'backend' | 'website' | 'corekeeper';

/**
 * Causes that are saved at first. "vm", "admin" and "restore" are worked out when
 * reading; "admin" and "restore" are saved once the admin action is due to go.
 */
export type RecordedCause =
  /** The restart every day at 5:00am, which keeps memory use low. */
  | 'daily'
  | 'maintenance'
  | 'updates'
  | 'release'
  | 'crash'
  | 'reboot'
  /** The game was on, but could not log in to Steam, so nobody could join. */
  | 'steam'
  /** The game closed while its service stayed on. */
  | 'closed'
  /** Stopped normally, but not by anything the dashboard knows about. */
  | 'unknown';

export interface OutageRecord {
  target: OutageTarget;
  startedAt: Date;
  /** Null while it is still down. */
  endedAt: Date | null;
  cause: RecordedCause;
}

export interface Outage extends Omit<OutageRecord, 'cause'> {
  cause: RecordedCause | 'vm' | 'admin' | 'restore';
}

export interface OutageHistory {
  /** Null until the backend has recorded anything. */
  recordedSince: Date | null;
  /** The past 90 days, newest first. */
  outages: Outage[];
}

export interface OutageStore {
  /** Saves this start and the outage before it. Returns that outage, if any. */
  registerStart(startedAt: Date, build: string): Promise<OutageRecord | null>;
  beat(stoppedCleanly: boolean): Promise<void>;
  record(outage: OutageRecord): Promise<void>;
  /** Ends outages from before this moment, such as when a reboot hid how they ended. */
  closeOpen(target: OutageTarget, endedAt: Date): Promise<void>;
  getOutages(): Promise<OutageHistory>;
}

/** Finds the admin action behind an outage "o", or null. */
const adminCause = `(
  SELECT CASE WHEN a.action LIKE 'restore:%' THEN 'restore'
    ELSE 'admin' END
  FROM admin_action AS a
  WHERE (
      (a.target = o.target AND (
        a.action IN ('stop', 'restart', 'update') OR a.action LIKE 'restore:%'
      ))
      OR (a.target = 'vm' AND a.action = 'reboot')
    )
    AND a.requested_at <= o.started_at + interval '5 seconds'
    -- The VM goes down shortly after the reboot is accepted.
    AND coalesce(a.finished_at, a.requested_at + interval '10 minutes')
      + CASE WHEN o.target = 'vm' THEN interval '2 minutes'
          ELSE interval '0' END
      >= o.started_at
  ORDER BY a.requested_at DESC
  LIMIT 1
)`;

/**
 * Admin actions are deleted before outages, so this keeps what they explained.
 * It starts a day early, as an outage begins a little after its action.
 */
export const saveAdminCauses = `UPDATE outage AS o
  SET cause = coalesce(${adminCause}, cause)
  WHERE started_at < now() - interval '13 days'
    AND cause NOT IN ('maintenance', 'daily', 'steam', 'closed', 'admin', 'restore')`;

export function createOutageStore(pool: Pick<Pool, 'query'>): OutageStore {
  return {
    async registerStart(startedAt, build) {
      const { rows } = await pool.query<OutageRecord>(
        `WITH gap AS (
           INSERT INTO outage (target, started_at, ended_at, cause)
           SELECT 'backend', seen_at, $1::timestamptz,
             CASE WHEN build <> $2 THEN 'release'
               WHEN stopped_cleanly THEN 'unknown'
               ELSE 'crash' END
           FROM backend_heartbeat WHERE seen_at < $1::timestamptz
           ON CONFLICT DO NOTHING
           RETURNING target, started_at, ended_at, cause
         ), beat AS (
           INSERT INTO backend_heartbeat (seen_at, build) VALUES (now(), $2)
           ON CONFLICT (only_row) DO UPDATE SET
             seen_at = excluded.seen_at, build = excluded.build,
             stopped_cleanly = false
         )
         SELECT target, started_at AS "startedAt", ended_at AS "endedAt", cause
         FROM gap`,
        [startedAt, build],
      );
      return rows[0] ?? null;
    },

    async beat(stoppedCleanly) {
      await pool.query(
        'UPDATE backend_heartbeat SET seen_at = now(), stopped_cleanly = $1',
        [stoppedCleanly],
      );
    },

    async record({ target, startedAt, endedAt, cause }) {
      // A known cause is never replaced by "unknown".
      await pool.query(
        `INSERT INTO outage AS o (target, started_at, ended_at, cause)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (target, started_at) DO UPDATE SET
           ended_at = coalesce(excluded.ended_at, o.ended_at),
           cause = CASE WHEN excluded.cause = 'unknown' THEN o.cause
             ELSE excluded.cause END`,
        [target, startedAt, endedAt, cause],
      );
    },

    async closeOpen(target, endedAt) {
      await pool.query(
        `UPDATE outage SET ended_at = $2
         WHERE target = $1 AND ended_at IS NULL AND started_at < $2`,
        [target, endedAt],
      );
    },

    async getOutages() {
      const since = await pool.query<{ recordedSince: Date }>(
        'SELECT recorded_since AS "recordedSince" FROM backend_heartbeat',
      );
      const { rows } = await pool.query<Outage>(
        `SELECT target, started_at AS "startedAt", ended_at AS "endedAt",
           CASE
             WHEN target = 'backend' AND EXISTS (
               SELECT 1 FROM outage AS v
               WHERE v.target = 'vm' AND v.started_at <= o.ended_at
                 AND v.ended_at >= o.started_at
             ) THEN 'vm'
             WHEN cause IN ('maintenance', 'daily', 'steam', 'closed') THEN cause
             ELSE coalesce(${adminCause}, cause)
           END AS cause
         FROM outage AS o
         WHERE started_at >= now() - interval '90 days'
         ORDER BY started_at DESC
         LIMIT 500`,
      );
      return {
        recordedSince: since.rows[0]?.recordedSince ?? null,
        outages: rows,
      };
    },
  };
}
