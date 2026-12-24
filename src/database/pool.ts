import pg from 'pg';
import type { Env } from '../config/env.js';

export function createPool(env: Env): pg.Pool {
  const pool = new pg.Pool({
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    max: 5,
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
  });

  // Without this, losing an idle connection (e.g. a closed tunnel) would crash the process.
  pool.on('error', (error) => {
    console.error('Database connection lost:', error.message);
  });

  return pool;
}
