import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type {
  Announcement,
  AnnouncementStore,
} from '../announcements/announcement.store.js';
import {
  isRegisteredGame,
  type GameServer,
  type GameServers,
} from '../games/games.js';
import {
  historyRanges,
  type HistoryRange,
  type HistoryStore,
} from '../monitoring/history.store.js';
import type { Monitor } from '../monitoring/monitor.js';
import type { Overview } from '../monitoring/overview.js';
import type { WorldBackup } from '../monitoring/snapshot.js';
import type { Outage, OutageStore } from '../outages/outage.store.js';

export interface PublicRouterOptions {
  monitor: Pick<
    Monitor,
    'getOverview' | 'getGameServers' | 'getWorldBackups' | 'getResources'
  >;
  history: Pick<
    HistoryStore,
    'getHistory' | 'getGameHistory' | 'getStartMemory'
  >;
  outages: Pick<OutageStore, 'getOutages'>;
  announcements: Pick<AnnouncementStore, 'get'>;
}

const rangeSchema = z.enum(Object.keys(historyRanges) as HistoryRange[]);
const PUBLIC_OUTAGE_MS = 30 * 86_400_000;
const RANGE_ERROR = { error: 'Choose a range of 1h, 24h or 7d' };

/*
 * Visitors see these answers without logging in. Every value is listed by hand,
 * so anything added to the internal data stays private until it is added here.
 */
function publicOverview(overview: Overview) {
  if (overview.status === 'unavailable') return { status: overview.status };
  const { memory, disk, network } = overview;
  return {
    status: overview.status,
    collectedAt: overview.collectedAt,
    uptimeSeconds: overview.uptimeSeconds,
    load: overview.load,
    cpu: {
      usagePercent: overview.cpu.usagePercent,
      cores: overview.cpu.cores,
    },
    memory: memory && {
      totalBytes: memory.totalBytes,
      availableBytes: memory.availableBytes,
      cacheBytes: memory.cacheBytes,
    },
    disk: disk && {
      totalBytes: disk.totalBytes,
      usedBytes: disk.usedBytes,
      availableBytes: disk.availableBytes,
    },
    network: network && {
      receivedBytesPerSecond: network.receivedBytesPerSecond,
      sentBytesPerSecond: network.sentBytesPerSecond,
    },
    services: overview.services.map(({ id, name, state, runningSince }) => ({
      id,
      name,
      state,
      runningSince,
    })),
  };
}

function publicGame(game: GameServer, backups: WorldBackup[] | null) {
  return {
    id: game.id,
    name: game.name,
    state: game.state,
    runningSince: game.runningSince,
    cpuPercent: game.cpuPercent,
    memoryBytes: game.memoryBytes,
    // The owner chose to show player names to visitors.
    players: game.players,
    lastSavedAt: game.lastSavedAt,
    // Only when: sizes stay private. The newest comes first.
    lastBackedUpAt: backups?.[0]?.savedAt ?? null,
  };
}

function publicGames(
  games: GameServers,
  getWorldBackups: Monitor['getWorldBackups'],
) {
  if (games.status === 'unavailable') return { status: games.status };
  return {
    status: games.status,
    collectedAt: games.collectedAt,
    maintenance: games.maintenance && {
      state: games.maintenance.state,
      at: games.maintenance.at,
    },
    servers: games.servers.map((game) =>
      publicGame(game, getWorldBackups(game.id)),
    ),
  };
}

/** Visitors learn about planned maintenance and daily restarts, but no other reason. */
function publicOutage({ startedAt, endedAt, cause }: Outage) {
  const daily = cause === 'daily';
  return {
    startedAt,
    endedAt,
    planned: daily || cause === 'maintenance',
    daily,
  };
}

function publicAnnouncement({
  message,
  style,
  postedAt,
  expiresAt,
}: Announcement) {
  return { message, style, postedAt, expiresAt };
}

export function createPublicRouter({
  monitor,
  history,
  outages,
  announcements,
}: PublicRouterOptions): Router {
  const router = Router();

  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 120,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests. Try again in a minute.' },
    }),
  );
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/overview', (_req, res) => {
    res.json(publicOverview(monitor.getOverview()));
  });

  router.get('/announcement', async (_req, res) => {
    const announcement = await announcements.get();
    res.json({
      announcement: announcement && publicAnnouncement(announcement),
    });
  });

  router.get('/history', async (req, res) => {
    const range = rangeSchema.safeParse(req.query.range);
    if (!range.success) {
      res.status(400).json(RANGE_ERROR);
      return;
    }
    res.json(await history.getHistory(range.data));
  });

  router.get('/games', (_req, res) => {
    res.json(publicGames(monitor.getGameServers(), monitor.getWorldBackups));
  });

  router.get('/games/:id/history', async (req, res) => {
    const { id } = req.params;
    if (!isRegisteredGame(id)) {
      res.status(404).json({ error: 'Unknown game server' });
      return;
    }
    const range = rangeSchema.safeParse(req.query.range);
    if (!range.success) {
      res.status(400).json(RANGE_ERROR);
      return;
    }
    res.json(await history.getGameHistory(id, range.data));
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

  router.get('/games/:id/backups', (req, res) => {
    const { id } = req.params;
    if (!isRegisteredGame(id)) {
      res.status(404).json({ error: 'Unknown game server' });
      return;
    }
    // Only when each was made, newest first. Null while the VM sends no readings.
    const backups = monitor.getWorldBackups(id);
    res.json({ backups: backups && backups.map(({ savedAt }) => savedAt) });
  });

  router.get('/games/:id/outages', async (req, res) => {
    const { id } = req.params;
    if (!isRegisteredGame(id)) {
      res.status(404).json({ error: 'Unknown game server' });
      return;
    }
    const since = Date.now() - PUBLIC_OUTAGE_MS;
    const recorded = await outages.getOutages();
    res.json({
      // Newest first. Only this game: other downtime stays private.
      outages: recorded.outages
        .filter(
          ({ target, startedAt, endedAt }) =>
            target === id && (!endedAt || startedAt.getTime() >= since),
        )
        .map(publicOutage),
    });
  });

  return router;
}
