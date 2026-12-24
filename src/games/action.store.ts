import type { Pool } from 'pg';

export interface ActionRequest {
  actor: string;
  action: string;
  target: string;
  ip?: string | undefined;
  requestId?: string | undefined;
}

/** A lasting record of who controlled what, and how it ended. */
export interface ActionStore {
  begin(request: ActionRequest): Promise<string>;
  finish(id: string, outcome: string): Promise<void>;
}

export function createActionStore(pool: Pick<Pool, 'query'>): ActionStore {
  return {
    async begin({ actor, action, target, ip, requestId }) {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO admin_action (actor, action, target, ip, request_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [actor, action, target, ip ?? null, requestId ?? null],
      );
      return String(rows[0]?.id);
    },
    async finish(id, outcome) {
      await pool.query(
        'UPDATE admin_action SET outcome = $2, finished_at = now() WHERE id = $1',
        [id, outcome],
      );
    },
  };
}
