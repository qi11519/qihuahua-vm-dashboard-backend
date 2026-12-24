import { Router } from 'express';
import { z } from 'zod';
import type { AuthStore } from '../auth/auth.store.js';
import { requireAdmin, requireSameOrigin } from '../auth/auth.middleware.js';
import { createAuthRouter } from '../auth/auth.router.js';
import { isRegisteredGame } from '../games/games.js';
import type { LogBuffer } from '../logs/log-buffer.js';
import type { Monitor } from '../monitoring/monitor.js';
import type { TrafficStore } from '../monitoring/traffic.store.js';

export interface AdminRouterOptions {
  authStore: AuthStore;
  appOrigin: string;
  isProduction: boolean;
  monitor: Pick<Monitor, 'getGameLog' | 'getBackups'>;
  traffic: Pick<TrafficStore, 'getTraffic'>;
  logs: Pick<LogBuffer, 'read'>;
}

const logQuerySchema = z.object({
  instance: z.string().max(64).optional(),
  after: z.coerce.number().int().min(0).default(0),
});

export function createAdminRouter({
  authStore,
  appOrigin,
  isProduction,
  monitor,
  traffic,
  logs,
}: AdminRouterOptions): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(requireSameOrigin(appOrigin));
  router.use('/auth', createAuthRouter(authStore, isProduction));

  // Everything added below this line requires login.
  router.use(requireAdmin(authStore, isProduction));

  router.get('/overview', async (_req, res) => {
    res.json({
      backups: monitor.getBackups(),
      traffic: await traffic.getTraffic(),
    });
  });

  router.get('/logs', (req, res) => {
    const query = logQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: 'Invalid request' });
      return;
    }
    res.json(logs.read(query.data.instance, query.data.after));
  });

  router.get('/games/:id/logs', (req, res) => {
    const { id } = req.params;
    if (!isRegisteredGame(id)) {
      res.status(404).json({ error: 'Unknown game server' });
      return;
    }
    const query = logQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: 'Invalid request' });
      return;
    }
    res.json(
      monitor.getGameLog(id).read(query.data.instance, query.data.after),
    );
  });

  return router;
}
