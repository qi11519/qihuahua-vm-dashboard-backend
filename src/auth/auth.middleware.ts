import type { Request, RequestHandler, Response } from 'express';
import type { AdminSession, AuthStore } from './auth.store.js';
import {
  hashSessionToken,
  readSessionToken,
  sessionCookieName,
} from './session.js';

/** Rejects changes sent from other websites (CSRF). */
export function requireSameOrigin(appOrigin: string): RequestHandler {
  return (req, res, next) => {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (isRead || req.headers.origin === appOrigin) {
      next();
      return;
    }
    res.status(403).json({ error: 'Request not allowed' });
  };
}

export function requireAdmin(
  store: AuthStore,
  isProduction: boolean,
): RequestHandler {
  const cookieName = sessionCookieName(isProduction);
  return async (req: Request, res: Response, next) => {
    const token = readSessionToken(req, cookieName);
    const session = token && (await store.getSession(hashSessionToken(token)));
    if (!session) {
      res.status(401).json({ error: 'Login required' });
      return;
    }
    res.locals.session = session;
    next();
  };
}

export function currentSession(res: Response): AdminSession {
  return res.locals.session as AdminSession;
}
