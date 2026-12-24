import { Router } from 'express';

export type DatabaseCheck = () => Promise<unknown>;

export function createHealthRouter(checkDatabase: DatabaseCheck): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    try {
      await checkDatabase();
      res.json({ status: 'ok', database: 'available' });
    } catch (error) {
      // Details stay in the server log; this endpoint needs no login.
      console.error(
        'Database check failed:',
        error instanceof Error ? error.message : 'unknown error',
      );
      res.status(503).json({ status: 'degraded', database: 'unavailable' });
    }
  });

  return router;
}
