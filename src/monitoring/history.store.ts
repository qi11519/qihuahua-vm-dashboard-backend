import type { Pool } from 'pg';
import { saveAdminCauses } from '../outages/outage.store.js';

export interface MetricSample {
  at: Date;
  cpuPercent: number | null;
  memoryPercent: number | null;
  diskPercent: number | null;
  receivedBytesPerSecond: number | null;
  sentBytesPerSecond: number | null;
}

export interface GameSample {
  at: Date;
  cpuPercent: number | null;
  memoryBytes: number | null;
  playerCount: number | null;
}

/** How much time each choice covers, and how much each point averages. */
export const historyRanges = {
  '1h': { seconds: 3_600, bucketSeconds: 60 },
  '24h': { seconds: 86_400, bucketSeconds: 600 },
  '7d': { seconds: 604_800, bucketSeconds: 3_600 },
} as const;

export type HistoryRange = keyof typeof historyRanges;

export interface History<Point> {
  from: Date;
  to: Date;
  bucketSeconds: number;
  /** Periods without readings are left out, never filled with zeros. */
  points: Point[];
}

export interface HistoryStore {
  save(sample: MetricSample): Promise<void>;
  saveGame(gameId: string, sample: GameSample): Promise<void>;
  deleteExpired(): Promise<void>;
  /**
   * The game's average memory soon after it started, to compare with now.
   * Null in the first 40 minutes, and once that time is over 7 days ago.
   */
  getStartMemory(gameId: string, startedAt: Date): Promise<number | null>;
  getHistory(range: HistoryRange): Promise<History<MetricSample>>;
  getGameHistory(
    gameId: string,
    range: HistoryRange,
  ): Promise<History<GameSample>>;
}

function period(range: HistoryRange) {
  const { seconds, bucketSeconds } = historyRanges[range];
  const bucketMs = bucketSeconds * 1000;
  const to = new Date();
  const from = new Date(
    Math.ceil((to.getTime() - seconds * 1000) / bucketMs) * bucketMs,
  );
  return { from, to, bucketSeconds };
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

    async saveGame(gameId, sample) {
      await pool.query(
        `INSERT INTO game_sample (
           game_id, collected_at, cpu_percent, memory_bytes, player_count
         ) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (game_id, collected_at) DO NOTHING`,
        [
          gameId,
          sample.at,
          sample.cpuPercent,
          sample.memoryBytes,
          sample.playerCount,
        ],
      );
    },

    async deleteExpired() {
      for (const table of ['metric_sample', 'game_sample']) {
        await pool.query(
          `DELETE FROM ${table} WHERE collected_at < now() - interval '7 days'`,
        );
      }
      await pool.query(
        "DELETE FROM outage WHERE started_at < now() - interval '90 days'",
      );
      await pool.query(saveAdminCauses);
      await pool.query(
        "DELETE FROM admin_action WHERE requested_at < now() - interval '14 days'",
      );
      await pool.query(
        "DELETE FROM auth_event WHERE occurred_at < now() - interval '14 days'",
      );
    },

    async getStartMemory(gameId, startedAt) {
      const { rows } = await pool.query<{ bytes: number | null }>(
        `SELECT avg(memory_bytes)::float8 AS bytes FROM game_sample
         WHERE game_id = $1 AND now() >= $2::timestamptz + interval '40 minutes'
           AND collected_at BETWEEN $2::timestamptz + interval '10 minutes'
             AND $2::timestamptz + interval '40 minutes'`,
        [gameId, startedAt],
      );
      return rows[0]?.bytes ?? null;
    },

    async getHistory(range) {
      const { from, to, bucketSeconds } = period(range);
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

    async getGameHistory(gameId, range) {
      const { from, to, bucketSeconds } = period(range);
      const { rows } = await pool.query<GameSample>(
        `SELECT
           date_bin(make_interval(secs => $1), collected_at, 'epoch') AS "at",
           avg(cpu_percent) AS "cpuPercent",
           avg(memory_bytes) AS "memoryBytes",
           max(player_count) AS "playerCount"
         FROM game_sample
         WHERE game_id = $2 AND collected_at >= $3
         GROUP BY 1
         ORDER BY 1`,
        [bucketSeconds, gameId, from],
      );
      return { from, to, bucketSeconds, points: rows };
    },
  };
}
