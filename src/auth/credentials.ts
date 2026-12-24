import { z } from 'zod';

/** Rules for creating the account. */
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9_-]{3,32}$/,
    'Username must be 3-32 letters, numbers, dashes or underscores',
  );

export const passwordSchema = z
  .string()
  .min(12, 'Password must have at least 12 characters')
  .max(256, 'Password must have at most 256 characters');

/** Login input is only bounded, so errors do not reveal the rules above. */
export const loginSchema = z.strictObject({
  username: z.string().min(1).max(64).trim().toLowerCase(),
  password: z.string().min(1).max(256),
});
