import express, { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  announcementStyles,
  type AnnouncementStore,
  type Author,
} from '../announcements/announcement.store.js';
import type { AuthStore } from '../auth/auth.store.js';
import {
  currentSession,
  requireAdmin,
  requireSameOrigin,
} from '../auth/auth.middleware.js';
import { createAuthRouter } from '../auth/auth.router.js';
import type { DatabaseReader } from '../database/details.js';
import type { DeploymentReader } from '../deployments/deployments.js';
import {
  gameActions,
  VM_TARGET,
  type ControlAction,
  type ControlRequest,
  type GameControl,
} from '../games/control.js';
import { isRegisteredGame, listGames, otherGamesOn } from '../games/games.js';
import type { LogBuffer } from '../logs/log-buffer.js';
import type { HistoryStore } from '../monitoring/history.store.js';
import type { Monitor } from '../monitoring/monitor.js';
import type { TrafficStore } from '../monitoring/traffic.store.js';
import type { OutageStore } from '../outages/outage.store.js';

export interface AdminRouterOptions {
  authStore: AuthStore;
  appOrigin: string;
  isProduction: boolean;
  monitor: Pick<
    Monitor,
    | 'getGameLog'
    | 'getBackups'
    | 'getWorldBackups'
    | 'getGameVersion'
    | 'getResources'
    | 'getUpdates'
    | 'getDocker'
    | 'getOverview'
    | 'getGameServers'
  >;
  history: Pick<HistoryStore, 'getStartMemory'>;
  outages: Pick<OutageStore, 'getOutages'>;
  announcements: Pick<AnnouncementStore, 'post' | 'remove'>;
  traffic: Pick<TrafficStore, 'getTraffic'>;
  logs: Pick<LogBuffer, 'read'>;
  control: GameControl;
  deployments: DeploymentReader;
  database: DatabaseReader;
}

/** The word makes sure that a world is never replaced by a stray click. */
const restoreSchema = z.strictObject({
  backupId: z.string().max(20),
  confirm: z.literal('RESTORE'),
});

/** The word makes sure that a game is never updated by a stray click. */
const updateSchema = z.strictObject({ confirm: z.literal('UPDATE') });

const actionSchema = z.strictObject({
  action: z.enum(gameActions),
  /** Only for starting while another game is on, which is then stopped. */
  replace: z
    .strictObject({
      // The games the admin was shown, so nothing else is ever stopped.
      games: z.array(z.string().max(32)).min(1).max(10),
      confirm: z.literal('CONFIRM'),
    })
    .optional(),
});

const announcementSchema = z.strictObject({
  // One line of plain text, without control characters.
  message: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^\P{Cc}*$/u),
  style: z.enum(announcementStyles),
  hours: z.union([1, 6, 24, 168].map((hours) => z.literal(hours))).nullable(),
});

function author(req: Request, res: Response): Author {
  return {
    actor: currentSession(res).username,
    ip: req.ip,
    requestId: res.locals.requestId as string,
  };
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
  history,
  outages,
  announcements,
  traffic,
  logs,
  control,
  deployments,
  database,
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
      updates: monitor.getUpdates(),
      gameUpdates: listGames().filter(
        ({ id }) => monitor.getGameVersion(id)?.updateAvailable,
      ),
    });
  });

  router.get('/resources', (_req, res) => {
    res.json({ services: monitor.getResources() });
  });

  /** Null while there are no readings. */
  function findService(id: string) {
    const overview = monitor.getOverview();
    if (overview.status !== 'available') return null;
    return overview.services.find((service) => service.id === id) ?? null;
  }

  router.get('/database', async (_req, res) => {
    const backups = monitor.getBackups();
    res.json({
      service: findService('postgresql'),
      backup: backups?.find((backup) => backup.id === 'dashboard') ?? null,
      details: await database.read(),
    });
  });

  router.get('/docker', (_req, res) => {
    res.json({
      service: findService('docker'),
      details: monitor.getDocker(),
    });
  });

  router.get('/outages', async (_req, res) => {
    res.json(await outages.getOutages());
  });

  router.get('/deployments', async (req, res) => {
    res.json(await deployments.read(req.query.fresh === '1'));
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

  router.get('/games/:id/memory', async (req, res) => {
    const { id } = req.params;
    if (!isRegisteredGame(id)) {
      res.status(404).json({ error: 'Unknown game server' });
      return;
    }
    const games = monitor.getGameServers();
    const game =
      games.status === 'available'
        ? games.servers.find((server) => server.id === id)
        : undefined;
    const since = game?.runningSince;
    const use = monitor
      .getResources()
      ?.find((service) => service.id === `${id}.service`);
    // Null values could not be measured, or the game is not running.
    res.json({
      memoryBytes: (since && use?.memoryBytes) || null,
      cacheBytes: since && use ? use.cacheBytes : null,
      startMemoryBytes: since
        ? await history.getStartMemory(id, new Date(since))
        : null,
    });
  });

  const limitActions = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests. Try again in a minute.' },
  });

  async function beginAction(
    req: Request<{ id: string }> | Request,
    res: Response,
    target: string,
    action: ControlAction,
    details: Pick<ControlRequest, 'backupId' | 'stopFirst'> = {},
  ): Promise<void> {
    if (!control.getStatus(target).enabled) {
      res.status(404).json({ error: 'This cannot be controlled here' });
      return;
    }
    const accepted = await control.begin({
      action,
      target,
      ...details,
      actor: currentSession(res).username,
      ip: req.ip,
      requestId: res.locals.requestId as string,
    });
    if (!accepted) {
      res.status(409).json({ error: 'Another action is still running' });
      return;
    }
    res.status(202).json(control.getStatus(target));
  }

  router.put(
    '/announcement',
    limitActions,
    express.json({ limit: '2kb' }),
    async (req, res) => {
      const input = announcementSchema.safeParse(req.body);
      if (!input.success) {
        res
          .status(400)
          .json({ error: 'Write a message of 1 to 200 characters' });
        return;
      }
      await announcements.post(input.data, author(req, res));
      res.status(204).end();
    },
  );

  router.delete('/announcement', limitActions, async (req, res) => {
    await announcements.remove(author(req, res));
    res.status(204).end();
  });

  router.get('/vm/control', (_req, res) => {
    res.json(control.getStatus(VM_TARGET));
  });

  router.post('/vm/reboot', limitActions, async (req, res) => {
    await beginAction(req, res, VM_TARGET, 'reboot');
  });

  router.get('/games/:id/control', (req, res) => {
    const { id } = req.params;
    if (!isRegisteredGame(id)) {
      res.status(404).json({ error: 'Unknown game server' });
      return;
    }
    res.json(control.getStatus(id));
  });

  router.get('/games/:id/backups', (req, res) => {
    const { id } = req.params;
    if (!isRegisteredGame(id)) {
      res.status(404).json({ error: 'Unknown game server' });
      return;
    }
    // Null while the VM is not sending readings.
    res.json({ backups: monitor.getWorldBackups(id) });
  });

  router.post(
    '/games/:id/restore',
    limitActions,
    express.json({ limit: '1kb' }),
    async (req: Request<{ id: string }>, res) => {
      const { id } = req.params;
      const input = restoreSchema.safeParse(req.body);
      if (!input.success) {
        res.status(400).json({ error: 'Choose a backup and type RESTORE' });
        return;
      }
      const { backupId } = input.data;
      const backups = isRegisteredGame(id) ? monitor.getWorldBackups(id) : null;
      if (!backups?.some((backup) => backup.id === backupId)) {
        res.status(404).json({ error: 'Unknown backup' });
        return;
      }
      await beginAction(req, res, id, 'restore', { backupId });
    },
  );

  router.get('/games/:id/version', (req, res) => {
    const { id } = req.params;
    if (!isRegisteredGame(id)) {
      res.status(404).json({ error: 'Unknown game server' });
      return;
    }
    res.json({ version: monitor.getGameVersion(id) });
  });

  router.post(
    '/games/:id/update',
    limitActions,
    express.json({ limit: '1kb' }),
    async (req: Request<{ id: string }>, res) => {
      const { id } = req.params;
      if (!updateSchema.safeParse(req.body).success) {
        res.status(400).json({ error: 'Type UPDATE to confirm' });
        return;
      }
      if (
        !isRegisteredGame(id) ||
        !monitor.getGameVersion(id)?.updateAvailable
      ) {
        res.status(404).json({ error: 'There is no update' });
        return;
      }
      await beginAction(req, res, id, 'update');
    },
  );

  router.get('/games/:id/game-id', async (req, res) => {
    res.json({ gameId: await control.getGameId(req.params.id) });
  });

  router.post(
    '/games/:id/actions',
    limitActions,
    express.json({ limit: '1kb' }),
    async (req: Request<{ id: string }>, res) => {
      const { id } = req.params;
      const input = actionSchema.safeParse(req.body);
      if (!input.success) {
        res.status(400).json({ error: 'Choose start, stop or restart' });
        return;
      }
      if (!isRegisteredGame(id)) {
        res.status(404).json({ error: 'Unknown game server' });
        return;
      }
      const { action, replace } = input.data;
      if (action !== 'start') {
        await beginAction(req, res, id, action);
        return;
      }
      const games = monitor.getGameServers();
      if (games.status !== 'available') {
        res.status(503).json({ error: 'It is unknown which game is running' });
        return;
      }
      const stopFirst = otherGamesOn(games.servers, id);
      const agreed = replace?.games ?? [];
      if (
        stopFirst.length !== agreed.length ||
        !stopFirst.every((game) => agreed.includes(game))
      ) {
        res.status(428).json({ error: 'Confirm which game server to stop' });
        return;
      }
      if (!stopFirst.every((game) => control.getStatus(game).enabled)) {
        res.status(404).json({ error: 'This cannot be controlled here' });
        return;
      }
      await beginAction(req, res, id, action, { stopFirst });
    },
  );

  return router;
}
