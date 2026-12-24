import express, { type ErrorRequestHandler, type Express } from 'express';
import {
  createHealthRouter,
  type DatabaseCheck,
} from './health/health.router.js';

export interface AppDependencies {
  checkDatabase: DatabaseCheck;
}

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  console.error('Unhandled request error:', error);
  if (res.headersSent) {
    next(error);
    return;
  }
  res.status(500).json({ error: 'Internal server error' });
};

export function createApp({ checkDatabase }: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use('/api/health', createHealthRouter(checkDatabase));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use(handleError);

  return app;
}
