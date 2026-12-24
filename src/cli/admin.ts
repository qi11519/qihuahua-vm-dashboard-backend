import { createAuthStore } from '../auth/auth.store.js';
import { passwordSchema, usernameSchema } from '../auth/credentials.js';
import { hashPassword } from '../auth/password.js';
import { loadEnv } from '../config/env.js';
import { createPool } from '../database/pool.js';
import { ask, askHidden } from './prompt.js';

async function askNewPassword(): Promise<string> {
  const input = passwordSchema.safeParse(
    await askHidden('New admin password (hidden): '),
  );
  if (!input.success) throw new Error(input.error.issues[0]?.message);
  if ((await askHidden('Type it again: ')) !== input.data) {
    throw new Error('The passwords do not match. Nothing was changed.');
  }
  return hashPassword(input.data);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== 'create' && command !== 'reset-password') {
    throw new Error('Use: admin create | admin reset-password');
  }
  if (!process.stdin.isTTY) {
    throw new Error('Run this directly in a terminal window.');
  }

  const env = loadEnv(process.env);
  const pool = createPool(env);
  try {
    const store = createAuthStore(pool);
    const existing = await store.getAccount();
    console.log(`Database: ${env.DB_NAME}`);

    if (command === 'create') {
      if (existing) {
        throw new Error('An admin account already exists.');
      }
      const username = usernameSchema.safeParse(await ask('Admin username: '));
      if (!username.success) throw new Error(username.error.issues[0]?.message);
      const created = await store.createAccount({
        username: username.data,
        passwordHash: await askNewPassword(),
      });
      if (!created) throw new Error('An admin account already exists.');
      console.log(`Done. Admin account "${username.data}" created.`);
      return;
    }

    if (!existing) throw new Error('There is no admin account yet.');
    console.log(`Admin account: ${existing.username}`);
    if (!(await store.resetPassword(await askNewPassword()))) {
      throw new Error('There is no admin account yet.');
    }
    console.log('Done. Password changed and all devices logged out.');
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Failed');
  process.exitCode = 1;
}
