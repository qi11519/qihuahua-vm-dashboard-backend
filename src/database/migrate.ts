import { runner } from 'node-pg-migrate';
import { loadEnv } from '../config/env.js';

try {
  const env = loadEnv(process.env);
  console.log(`Updating database "${env.DB_NAME}"...`);
  const applied = await runner({
    databaseUrl: {
      host: env.DB_HOST,
      port: env.DB_PORT,
      database: env.DB_NAME,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      connectionTimeoutMillis: 5_000,
    },
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migration',
    log: () => undefined,
  });
  console.log(
    applied.length > 0
      ? `Done. Applied: ${applied.map((item) => item.name).join(', ')}`
      : 'Already up to date.',
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Migration failed');
  process.exitCode = 1;
}
