import type { Pool } from 'pg';

export interface MetricSample {
  at: Date;
  cpuPercent: number | null;
  memoryPercent: number | null;
  diskPercent: number | null;
  receivedBytesPerSecond: number | null;
  sentBytesPerSecond: number | null;
}

/** How much time each choice covers, and how much each point averages. */
export const historyRanges = {
  '1h': { seconds: 3_600, bucketSeconds: 60 },
  '24h': { seconds: 86_400, bucketSeconds: 600 },
  '7d': { seconds: 604_800, bucketSeconds: 3_600 },
} as const;

export type HistoryRange = keyof typeof historyRanges;

export interface History {
  from: Date;
  to: Date;
  bucketSeconds: number;
  /** Periods without readings are left out, never filled with zeros. */
  points: MetricSample[];
}

export interface HistoryStore {
  save(sample: MetricSample): Promise<void>;
  deleteExpired(): Promise<void>;
  getHistory(range: HistoryRange): Promise<History>;
}

export function createHistoryStore(pool: Pool): HistoryStore {
  return {
    async save(sample) {
      await pool.query(
        `INSERT INTO metric_sample (
           collected_at, cpu_percent, memory_percent, disk_percent,
           received_bytes_per_second, sent_bytes_per_second
         ) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (collected_at) DO NOTHING`,
        [
          sample.at,
          sample.cpuPercent,
          sample.memoryPercent,
          sample.diskPercent,
          sample.receivedBytesPerSecond,
          sample.sentBytesPerSecond,
        ],
      );
    },

    async deleteExpired() {
      await pool.query(
        `DELETE FROM metric_sample WHERE collected_at < now() - interval '7 days'`,
      );
    },

    async getHistory(range) {
      const { seconds, bucketSeconds } = historyRanges[range];
      const bucketMs = bucketSeconds * 1000;
      const to = new Date();
      const from = new Date(
        Math.ceil((to.getTime() - seconds * 1000) / bucketMs) * bucketMs,
      );
      const { rows } = await pool.query<MetricSample>(
        `SELECT
           date_bin(make_interval(secs => $1), collected_at, 'epoch') AS "at",
           avg(cpu_percent) AS "cpuPercent",
           avg(memory_percent) AS "memoryPercent",
           avg(disk_percent) AS "diskPercent",
           avg(received_bytes_per_second) AS "receivedBytesPerSecond",
           avg(sent_bytes_per_second) AS "sentBytesPerSecond"
         FROM metric_sample
         WHERE collected_at >= $2
         GROUP BY 1
         ORDER BY 1`,
        [bucketSeconds, from],
      );
      return { from, to, bucketSeconds, points: rows };
    },
  };
}
