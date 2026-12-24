import type { Pool, PoolClient } from 'pg';

export type AuthEventName =
  | 'login_succeeded'
  | 'login_failed'
  | 'logout'
  | 'admin_created'
  | 'password_reset';

export interface AuthEvent {
  event: AuthEventName;
  ip?: string | undefined;
  requestId?: string | undefined;
}

export interface AdminAccount {
  username: string;
  passwordHash: string;
}

export interface AdminSession {
  username: string;
  expiresAt: Date;
}

export interface AuthStore {
  getAccount(): Promise<AdminAccount | undefined>;
  /** Returns false if an administrator already exists. */
  createAccount(account: AdminAccount): Promise<boolean>;
  /** Also ends every session. Returns false if there is no administrator. */
  resetPassword(passwordHash: string): Promise<boolean>;
  createSession(tokenHash: Buffer, expiresAt: Date): Promise<void>;
  getSession(tokenHash: Buffer): Promise<AdminSession | undefined>;
  /** Returns false if the session did not exist. */
  deleteSession(tokenHash: Buffer): Promise<boolean>;
  recordEvent(event: AuthEvent): Promise<void>;
}

type Queryable = Pick<Pool, 'query'>;

async function insertEvent(db: Queryable, event: AuthEvent): Promise<void> {
  await db.query(
    'INSERT INTO auth_event (event, ip, request_id) VALUES ($1, $2, $3)',
    [event.event, event.ip ?? null, event.requestId ?? null],
  );
}

export function createAuthStore(pool: Pool): AuthStore {
  async function inTransaction<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    let failure: Error | undefined;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      failure = error instanceof Error ? error : new Error('Database error');
      throw error;
    } finally {
      // Passing the error discards the connection, which also rolls back.
      client.release(failure);
    }
  }

  return {
    async getAccount() {
      const { rows } = await pool.query<{
        username: string;
        password_hash: string;
      }>('SELECT username, password_hash FROM admin_account');
      const row = rows[0];
      return row && { username: row.username, passwordHash: row.password_hash };
    },

    createAccount({ username, passwordHash }) {
      return inTransaction(async (client) => {
        const { rowCount } = await client.query(
          `INSERT INTO admin_account (username, password_hash) VALUES ($1, $2)
           ON CONFLICT (id) DO NOTHING`,
          [username, passwordHash],
        );
        if (rowCount !== 1) return false;
        await insertEvent(client, { event: 'admin_created' });
        return true;
      });
    },

    resetPassword(passwordHash) {
      return inTransaction(async (client) => {
        const { rowCount } = await client.query(
          'UPDATE admin_account SET password_hash = $1, updated_at = now()',
          [passwordHash],
        );
        if (rowCount !== 1) return false;
        await client.query('DELETE FROM admin_session');
        await insertEvent(client, { event: 'password_reset' });
        return true;
      });
    },

    async createSession(tokenHash, expiresAt) {
      await pool.query('DELETE FROM admin_session WHERE expires_at <= now()');
      await pool.query(
        'INSERT INTO admin_session (token_hash, expires_at) VALUES ($1, $2)',
        [tokenHash, expiresAt],
      );
    },

    async getSession(tokenHash) {
      const { rows } = await pool.query<{ username: string; expires_at: Date }>(
        `SELECT a.username, s.expires_at
         FROM admin_session s CROSS JOIN admin_account a
         WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [tokenHash],
      );
      const row = rows[0];
      return row && { username: row.username, expiresAt: row.expires_at };
    },

    async deleteSession(tokenHash) {
      const { rowCount } = await pool.query(
        'DELETE FROM admin_session WHERE token_hash = $1',
        [tokenHash],
      );
      return rowCount === 1;
    },

    recordEvent(event) {
      return insertEvent(pool, event);
    },
  };
}
