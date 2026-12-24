import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AuthStore } from './auth.store.js';
import { currentSession, requireAdmin } from './auth.middleware.js';
import { loginSchema } from './credentials.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  createSessionToken,
  hashSessionToken,
  readSessionToken,
  SESSION_DURATION_MS,
  sessionCookieName,
  sessionCookieOptions,
} from './session.js';

export function createAuthRouter(
  store: AuthStore,
  isProduction: boolean,
): Router {
  const router = Router();
  const cookieName = sessionCookieName(isProduction);
  const cookieOptions = sessionCookieOptions(isProduction);
  // Checked when no account exists, so response time does not reveal that.
  const placeholderHash = hashPassword(createSessionToken());

  const limitFailedLogins = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Try again later.' },
  });

  router.post(
    '/login',
    limitFailedLogins,
    express.json({ limit: '10kb' }),
    async (req, res) => {
      const input = loginSchema.safeParse(req.body);
      if (!input.success) {
        res.status(400).json({ error: 'Enter a username and password' });
        return;
      }

      const account = await store.getAccount();
      const passwordMatches = await verifyPassword(
        account?.passwordHash ?? (await placeholderHash),
        input.data.password,
      );
      const details = { ip: req.ip, requestId: res.locals.requestId as string };

      if (
        !account ||
        !passwordMatches ||
        account.username !== input.data.username
      ) {
        await store.recordEvent({ event: 'login_failed', ...details });
        res.status(401).json({ error: 'Incorrect username or password' });
        return;
      }

      const oldToken = readSessionToken(req, cookieName);
      if (oldToken) await store.deleteSession(hashSessionToken(oldToken));

      const token = createSessionToken();
      const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
      await store.recordEvent({ event: 'login_succeeded', ...details });
      await store.createSession(hashSessionToken(token), expiresAt);

      res.cookie(cookieName, token, { ...cookieOptions, expires: expiresAt });
      res.json({ username: account.username, expiresAt });
    },
  );

  router.post('/logout', async (req, res) => {
    const token = readSessionToken(req, cookieName);
    if (token && (await store.deleteSession(hashSessionToken(token)))) {
      await store.recordEvent({
        event: 'logout',
        ip: req.ip,
        requestId: res.locals.requestId as string,
      });
    }
    res.clearCookie(cookieName, cookieOptions);
    res.status(204).end();
  });

  router.get('/session', requireAdmin(store, isProduction), (_req, res) => {
    const { username, expiresAt } = currentSession(res);
    res.json({ username, expiresAt });
  });

  return router;
}
