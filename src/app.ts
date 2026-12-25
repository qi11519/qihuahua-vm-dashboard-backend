import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type Express } from 'express';
import helmet from 'helmet';
import {
  createAdminRouter,
  type AdminRouterOptions,
} from './admin/admin.router.js';
import {
  createPublicRouter,
  type PublicRouterOptions,
} from './public/public.router.js';
import {
  createHealthRouter,
  type DatabaseCheck,
} from './health/health.router.js';

export interface AppDependencies {
  authStore: AdminRouterOptions['authStore'];
  appOrigin: string;
  isProduction: boolean;
  monitor: AdminRouterOptions['monitor'] & PublicRouterOptions['monitor'];
  history: AdminRouterOptions['history'] & PublicRouterOptions['history'];
  outages: AdminRouterOptions['outages'];
  announcements: AdminRouterOptions['announcements'] &
    PublicRouterOptions['announcements'];
  traffic: AdminRouterOptions['traffic'];
  logs: AdminRouterOptions['logs'];
  control: AdminRouterOptions['control'];
  deployments: AdminRouterOptions['deployments'];
  database: AdminRouterOptions['database'];
  checkDatabase: DatabaseCheck;
  /** Receives one line per change or failed request. */
  logRequest?: (line: string) => void;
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
  logRequest,
  ...options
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

  app.use((req, res, next) => {
    // Without the query string, which could hold private values.
    const { method, path } = req;
    res.on('finish', () => {
      if (method !== 'GET' || res.statusCode >= 400) {
        logRequest?.(`${method} ${path} ${res.statusCode}`);
      }
    });
    next();
  });

  app.use('/api/health', createHealthRouter(checkDatabase));
  app.use('/api/public', createPublicRouter(options));
  app.use('/api/admin', createAdminRouter(options));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(handleError);

  return app;
}
