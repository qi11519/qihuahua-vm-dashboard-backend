import { execFile } from 'node:child_process';
import type { Env } from '../config/env.js';
import type { ActionRequest, ActionStore } from './action.store.js';

export const gameActions = ['start', 'stop', 'restart'] as const;
export type GameAction = (typeof gameActions)[number];

/** "unknown" means the connection ended before the VM answered. */
export type ActionOutcome =
  'done' | 'backup-failed' | 'busy' | 'failed' | 'unknown';

export interface ControlStatus {
  enabled: boolean;
  running: { action: GameAction; startedAt: string } | null;
  /** The latest finished action since the backend started. */
  last: {
    action: GameAction;
    outcome: ActionOutcome;
    finishedAt: string;
  } | null;
}

export interface GameControl {
  getStatus(gameId: string): ControlStatus;
  /** Null if the VM does not know it. */
  getGameId(gameId: string): Promise<string | null>;
  /** Returns false if another action is still running. */
  begin(request: ActionRequest & { action: GameAction }): Promise<boolean>;
}

type ControlCommand = GameAction | 'game-id';
export type RunCommand = (command: ControlCommand) => Promise<string>;

/** The VM's control account accepts only these commands, for this one game. */
const CONTROLLED_GAME = 'corekeeper';
/** Stopping includes a world backup, so it can take a while. */
const TIMEOUT_MS = 5 * 60_000;

export function sshControl(env: Env): RunCommand | undefined {
  if (env.CONTROL_SOURCE === 'off') return undefined;
  const options = ['BatchMode=yes', 'ConnectTimeout=10'];
  options.push('ServerAliveInterval=15', 'ServerAliveCountMax=4');
  const args = ['-T', ...options.flatMap((option) => ['-o', option])];
  return (command) =>
    new Promise((resolve, reject) => {
      execFile(
        'ssh',
        [...args, 'qihuahua-control', command],
        { timeout: TIMEOUT_MS, maxBuffer: 4_096, windowsHide: true },
        // The VM reports problems in its answer, so keep that when there is one.
        (error, stdout) => {
          if (stdout.trim()) resolve(stdout.trim());
          else reject(error ?? new Error('no answer'));
        },
      );
    });
}

const outcomes = new Map<string, ActionOutcome>([
  ['ok', 'done'],
  ['error backup', 'backup-failed'],
  ['error busy', 'busy'],
  ['error failed', 'failed'],
]);

export function createGameControl(
  run: RunCommand | undefined,
  store: ActionStore,
): GameControl {
  let running: ControlStatus['running'] = null;
  let last: ControlStatus['last'] = null;

  const isControlled = (gameId: string) =>
    run !== undefined && gameId === CONTROLLED_GAME;

  async function perform(
    runCommand: RunCommand,
    action: GameAction,
    recordId: string,
  ): Promise<void> {
    const outcome = await runCommand(action).then(
      (answer) => outcomes.get(answer) ?? 'unknown',
      () => 'unknown' as const,
    );
    last = { action, outcome, finishedAt: new Date().toISOString() };
    running = null;
    console.log(`${CONTROLLED_GAME} ${action}: ${outcome}`);
    await store.finish(recordId, outcome).catch((error: unknown) => {
      console.error(
        'Could not record the result:',
        error instanceof Error ? error.message : 'unknown error',
      );
    });
  }

  return {
    getStatus(gameId) {
      if (!isControlled(gameId)) {
        return { enabled: false, running: null, last: null };
      }
      return { enabled: true, running, last };
    },

    async getGameId(gameId) {
      if (!run || !isControlled(gameId)) return null;
      const answer = await run('game-id');
      return /^[A-Za-z0-9]{8,64}$/.test(answer) ? answer : null;
    },

    async begin(request) {
      if (!run || !isControlled(request.target)) {
        throw new Error('This game cannot be controlled');
      }
      if (running) return false;
      const { action } = request;
      running = { action, startedAt: new Date().toISOString() };
      try {
        // Recorded first: nothing happens without a trace.
        const recordId = await store.begin(request);
        void perform(run, action, recordId);
        return true;
      } catch (error) {
        running = null;
        throw error;
      }
    },
  };
}
