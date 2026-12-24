import { Router } from 'express';
import { z } from 'zod';
import type { AuthStore } from '../auth/auth.store.js';
import { requireAdmin, requireSameOrigin } from '../auth/auth.middleware.js';
import { createAuthRouter } from '../auth/auth.router.js';
import {
  historyRanges,
  type HistoryRange,
  type HistoryStore,
} from '../monitoring/history.store.js';
import type { Monitor } from '../monitoring/monitor.js';

export interface AdminRouterOptions {
  authStore: AuthStore;
  appOrigin: string;
  isProduction: boolean;
  monitor: Pick<Monitor, 'getOverview'>;
  history: Pick<HistoryStore, 'getHistory'>;
}

const rangeSchema = z.enum(Object.keys(historyRanges) as HistoryRange[]);

export function createAdminRouter({
  authStore,
  appOrigin,
  isProduction,
  monitor,
  history,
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

  router.get('/monitoring/overview', (_req, res) => {
    res.json(monitor.getOverview());
  });

  router.get('/monitoring/history', async (req, res) => {
    const range = rangeSchema.safeParse(req.query.range);
    if (!range.success) {
      res.status(400).json({ error: 'Choose a range of 1h, 24h or 7d' });
      return;
    }
    res.json(await history.getHistory(range.data));
  });

  return router;
}
