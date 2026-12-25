import pg, { type Pool } from 'pg';

export interface DatabaseDetails {
  version: string;
  startedAt: Date;
  sizeBytes: number;
  connections: { used: number; limit: number };
  /** Largest first. */
  tables: { name: string; rows: number; sizeBytes: number }[];
}

export interface DatabaseReader {
  read(): Promise<DatabaseDetails>;
}

interface Summary {
  version: string;
  startedAt: Date;
  sizeBytes: number;
  used: number;
  limit: number;
}

/** Only reads about the dashboard's own database, never what is in it. */
export function createDatabaseReader(
  pool: Pick<Pool, 'query'>,
): DatabaseReader {
  return {
    async read() {
      const { rows } = await pool.query<Summary>(
        `SELECT split_part(current_setting('server_version'), ' ', 1) AS version,
           pg_postmaster_start_time() AS "startedAt",
           pg_database_size(current_database())::float8 AS "sizeBytes",
           (SELECT sum(numbackends) FROM pg_stat_database)::int AS used,
           current_setting('max_connections')::int AS "limit"`,
      );
      const summary = rows[0];
      if (!summary) throw new Error('The database gave no answer');

      const sizes = await pool.query<{ name: string; sizeBytes: number }>(
        `SELECT relname AS name,
           pg_total_relation_size(oid)::float8 AS "sizeBytes"
         FROM pg_class
         WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
         ORDER BY 2 DESC, 1`,
      );
      const counts = new Map<string, number>();
      if (sizes.rows.length > 0) {
        // PostgreSQL's own row estimates can be missing or far off for small tables.
        const counted = await pool.query<{ name: string; rows: number }>(
          sizes.rows
            .map(
              ({ name }) =>
                `SELECT ${pg.escapeLiteral(name)} AS name, count(*)::float8 AS rows
                 FROM public.${pg.escapeIdentifier(name)}`,
            )
            .join(' UNION ALL '),
        );
        for (const { name, rows: count } of counted.rows) {
          counts.set(name, count);
        }
      }
      const { version, startedAt, sizeBytes, used, limit } = summary;
      return {
        version,
        startedAt,
        sizeBytes,
        connections: { used, limit },
        tables: sizes.rows.map((table) => ({
          ...table,
          rows: counts.get(table.name) ?? 0,
        })),
      };
    },
  };
}
