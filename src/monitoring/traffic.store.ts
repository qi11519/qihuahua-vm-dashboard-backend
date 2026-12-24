import type { Pool } from 'pg';

/** The VM's traffic totals since it last started. */
export interface TrafficCounter {
  at: Date;
  bootedAt: Date;
  receivedBytes: number;
  sentBytes: number;
}

export interface MonthlyTraffic {
  receivedBytes: number;
  sentBytes: number;
  limitBytes: number;
  countedSince: Date;
}

export interface TrafficStore {
  saveTraffic(counter: TrafficCounter): Promise<void>;
  /** Null until this month's first reading. */
  getTraffic(now?: Date): Promise<MonthlyTraffic | null>;
}

/** The hosting plan includes 2,000 GB a month. */
const MONTHLY_LIMIT_BYTES = 2_000e9;

const malaysiaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function monthOf(time: Date): string {
  return `${malaysiaDate.format(time).slice(0, 7)}-01`;
}

export function createTrafficStore(pool: Pick<Pool, 'query'>): TrafficStore {
  return {
    async saveTraffic({ at, bootedAt, receivedBytes, sentBytes }) {
      // Adds what was used since the last reading, even if the backend was off
      // in between. After a reboot, the totals themselves are the new usage.
      await pool.query(
        `WITH last AS (
           SELECT counter_received, counter_sent,
             abs(extract(epoch FROM booted_at - $3::timestamptz)) < 120
               AND counter_received <= $4::float8
               AND counter_sent <= $5::float8 AS same_boot
           FROM traffic_month ORDER BY month DESC LIMIT 1
         ), used AS (
           SELECT
             CASE WHEN last.same_boot IS NULL THEN 0
               WHEN last.same_boot THEN $4::float8 - last.counter_received
               ELSE $4::float8 END AS received,
             CASE WHEN last.same_boot IS NULL THEN 0
               WHEN last.same_boot THEN $5::float8 - last.counter_sent
               ELSE $5::float8 END AS sent
           FROM (SELECT 1) AS one LEFT JOIN last ON true
         )
         INSERT INTO traffic_month AS t (
           month, received_bytes, sent_bytes, counted_since,
           booted_at, counter_received, counter_sent
         )
         SELECT $1::date, received, sent, $2::timestamptz, $3::timestamptz,
           $4::float8, $5::float8
         FROM used
         ON CONFLICT (month) DO UPDATE SET
           received_bytes = t.received_bytes + excluded.received_bytes,
           sent_bytes = t.sent_bytes + excluded.sent_bytes,
           booted_at = excluded.booted_at,
           counter_received = excluded.counter_received,
           counter_sent = excluded.counter_sent`,
        [monthOf(at), at, bootedAt, receivedBytes, sentBytes],
      );
    },

    async getTraffic(now = new Date()) {
      const { rows } = await pool.query<Omit<MonthlyTraffic, 'limitBytes'>>(
        `SELECT received_bytes AS "receivedBytes", sent_bytes AS "sentBytes",
           counted_since AS "countedSince"
         FROM traffic_month WHERE month = $1::date`,
        [monthOf(now)],
      );
      return rows[0] ? { ...rows[0], limitBytes: MONTHLY_LIMIT_BYTES } : null;
    },
  };
}
