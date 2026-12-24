import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Env } from '../config/env.js';
import {
  buildOverview,
  type AvailableOverview,
  type Overview,
} from './overview.js';
import { parseSnapshot, type Snapshot } from './snapshot.js';

export interface Monitor {
  getOverview(): Overview;
  stop(): void;
}

export interface MonitorCommand {
  file: string;
  args: string[];
}

/** Readings arrive every 5 seconds; after this long they are out of date. */
const STALE_AFTER_MS = 20_000;
const MAX_SNAPSHOT_LINES = 100;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 60_000;

/** The command is fixed by settings. Nothing from a request reaches it. */
export function monitorCommand(env: Env): MonitorCommand | undefined {
  switch (env.MONITOR_SOURCE) {
    case 'off':
      return undefined;
    case 'local':
      return { file: '/usr/local/sbin/vm-monitor', args: [] };
    case 'ssh':
      return {
        file: 'ssh',
        args: [
          '-T',
          '-o',
          'BatchMode=yes',
          '-o',
          'ConnectTimeout=10',
          '-o',
          'ServerAliveInterval=15',
          '-o',
          'ServerAliveCountMax=2',
          env.MONITOR_SSH_HOST,
        ],
      };
  }
}

export function startMonitor(
  command: MonitorCommand | undefined,
  onReading?: (overview: AvailableOverview) => void,
): Monitor {
  let child: ChildProcess | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let retryDelay = FIRST_RETRY_MS;
  let stopped = false;
  let previous: Snapshot | undefined;
  let latest: { overview: Overview; receivedAt: number } | undefined;

  function handleSnapshot(lines: string[]): void {
    const snapshot = parseSnapshot(lines);
    const now = new Date();
    const overview = buildOverview(snapshot, previous, now);
    latest = { overview, receivedAt: now.getTime() };
    onReading?.(overview);
    previous = snapshot;
    retryDelay = FIRST_RETRY_MS;
  }

  function connect({ file, args }: MonitorCommand): void {
    let lines: string[] | undefined;
    let ended = false;
    previous = undefined;

    const current = spawn(file, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    child = current;

    createInterface({ input: current.stdout }).on('line', (line) => {
      if (line === 'begin') {
        lines = [];
      } else if (line === 'end') {
        if (lines) handleSnapshot(lines);
        lines = undefined;
      } else if (lines && lines.length < MAX_SNAPSHOT_LINES) {
        lines.push(line);
      }
    });

    const onEnd = (reason: string) => {
      if (ended || stopped) return;
      ended = true;
      console.error(
        `VM monitor stopped (${reason}). Retrying in ${retryDelay / 1000}s.`,
      );
      retryTimer = setTimeout(() => connect({ file, args }), retryDelay);
      retryDelay = Math.min(retryDelay * 2, LONGEST_RETRY_MS);
    };
    current.on('error', (error) => onEnd(error.message));
    current.on('close', (code) => onEnd(`exit code ${code}`));
  }

  if (command) connect(command);

  return {
    getOverview() {
      const isFresh = latest && Date.now() - latest.receivedAt < STALE_AFTER_MS;
      return latest && isFresh ? latest.overview : { status: 'unavailable' };
    },
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      child?.kill();
    },
  };
}
