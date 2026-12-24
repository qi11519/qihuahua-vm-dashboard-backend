import { Router } from 'express';
import type { AuthStore } from '../auth/auth.store.js';
import { requireAdmin, requireSameOrigin } from '../auth/auth.middleware.js';
import { createAuthRouter } from '../auth/auth.router.js';

export interface AdminRouterOptions {
  authStore: AuthStore;
  appOrigin: string;
  isProduction: boolean;
}

export function createAdminRouter({
  authStore,
  appOrigin,
  isProduction,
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

  return router;
}
