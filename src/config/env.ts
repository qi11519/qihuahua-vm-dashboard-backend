import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: port.default(3000),
    APP_ORIGIN: z
      .url()
      .refine(
        (value) => new URL(value).origin === value,
        'must be an address without a path or trailing slash',
      )
      .default('http://localhost:5173'),
    MONITOR_SOURCE: z.enum(['off', 'ssh', 'local']).default('off'),
    MONITOR_SSH_HOST: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]*$/i)
      .default('qihuahua-monitor'),
    /** Start, stop and restart game servers. Live site only. */
    CONTROL_SOURCE: z.enum(['off', 'ssh']).default('off'),
    DB_HOST: z.string().min(1),
    DB_PORT: port,
    DB_NAME: z.string().min(1),
    DB_USER: z.string().min(1),
    DB_PASSWORD: z
      .string()
      .min(1)
      .refine((value) => value !== 'replace-me', 'must be set in .env'),
  })
  .refine(
    (env) =>
      env.NODE_ENV === 'production' ||
      (env.DB_NAME !== 'dashboard_prod' && env.DB_USER !== 'dashboard_prod'),
    {
      path: ['DB_NAME'],
      message: 'a local backend must not use the PROD database',
    },
  )
  .refine(
    (env) => env.NODE_ENV === 'production' || env.CONTROL_SOURCE === 'off',
    {
      path: ['CONTROL_SOURCE'],
      message: 'a local backend must not control the real game server',
    },
  )
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' || env.APP_ORIGIN.startsWith('https://'),
    { path: ['APP_ORIGIN'], message: 'must use https in production' },
  );

export type Env = z.infer<typeof envSchema>;

/** Validates settings. Errors name the setting but never include its value. */
export function loadEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `- ${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid settings:\n${problems.join('\n')}`);
  }
  return result.data;
}
