import type { Pool } from 'pg';

export const announcementStyles = ['info', 'warning'] as const;

export interface Announcement {
  message: string;
  style: (typeof announcementStyles)[number];
  postedAt: Date;
  /** Null means it stays until it is removed. */
  expiresAt: Date | null;
}

export interface NewAnnouncement {
  message: string;
  style: Announcement['style'];
  /** Null means it stays until it is removed. */
  hours: number | null;
}

export interface Author {
  actor: string;
  ip?: string | undefined;
  requestId?: string | undefined;
}

export interface AnnouncementStore {
  /** Returns null when there is none, or its time is over. */
  get(): Promise<Announcement | null>;
  /** Replaces the current one. */
  post(announcement: NewAnnouncement, author: Author): Promise<void>;
  remove(author: Author): Promise<void>;
}

/** Saves who did it together with the change itself. */
const recordAction = `INSERT INTO admin_action (
    actor, action, target, ip, request_id, outcome, finished_at
  ) VALUES ($1, $2, 'announcement', $3, $4, 'done', now())`;

function actionValues(action: string, { actor, ip, requestId }: Author) {
  return [actor, action, ip ?? null, requestId ?? null];
}

export function createAnnouncementStore(
  pool: Pick<Pool, 'query'>,
): AnnouncementStore {
  return {
    async get() {
      const { rows } = await pool.query<Announcement>(
        `SELECT message, style, posted_at AS "postedAt",
           expires_at AS "expiresAt"
         FROM announcement WHERE expires_at IS NULL OR expires_at > now()`,
      );
      return rows[0] ?? null;
    },

    async post({ message, style, hours }, author) {
      await pool.query(
        `WITH recorded AS (${recordAction})
         INSERT INTO announcement (message, style, expires_at)
         VALUES ($5, $6, now() + make_interval(hours => $7::int))
         ON CONFLICT (only_row) DO UPDATE SET
           message = excluded.message, style = excluded.style,
           posted_at = excluded.posted_at, expires_at = excluded.expires_at`,
        [...actionValues('post', author), message, style, hours],
      );
    },

    async remove(author) {
      await pool.query(
        `WITH recorded AS (${recordAction}) DELETE FROM announcement`,
        actionValues('remove', author),
      );
    },
  };
}
