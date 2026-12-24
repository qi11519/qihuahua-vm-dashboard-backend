import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type Express } from 'express';
import helmet from 'helmet';
import {
  createAdminRouter,
  type AdminRouterOptions,
} from './admin/admin.router.js';
import {
  createHealthRouter,
  type DatabaseCheck,
} from './health/health.router.js';

export interface AppDependencies extends AdminRouterOptions {
  checkDatabase: DatabaseCheck;
}

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  const status = Number(error?.status);
  const isClientError = status >= 400 && status < 500;
  if (!isClientError) {
    // Log only the stack: error objects can carry request data such as passwords.
    console.error(
      `Request ${res.locals.requestId} failed:`,
      error instanceof Error ? error.stack : 'unknown error',
    );
  }
  if (res.headersSent) {
    next(error);
    return;
  }
  if (isClientError) {
    res.status(status).json({ error: 'Invalid request' });
    return;
  }
  res.status(500).json({ error: 'Internal server error' });
};

export function createApp({
  checkDatabase,
  ...adminOptions
}: AppDependencies): Express {
  const app = express();
  // Trust the visitor address only when passed on by a proxy on this machine.
  app.set('trust proxy', 'loopback');

  app.use(helmet());
  app.use((_req, res, next) => {
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.set('X-Request-Id', requestId);
    next();
  });

  app.use('/api/health', createHealthRouter(checkDatabase));
  app.use('/api/admin', createAdminRouter(adminOptions));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(handleError);

  return app;
}
