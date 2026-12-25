import { execFile } from 'node:child_process';
import type { Env } from '../config/env.js';
import type { ActionRequest, ActionStore } from './action.store.js';

export const gameActions = ['start', 'stop', 'restart'] as const;
export type GameAction = (typeof gameActions)[number];
/** Reboots the whole VM, after backing up the world and stopping the game. */
export type ControlAction = GameAction | 'reboot' | 'restore' | 'update';

/** "unknown" means the connection ended before the VM answered. */
export type ActionOutcome =
  | 'done'
  | 'backup-failed'
  | 'busy'
  | 'failed'
  /** The chosen backup is missing or damaged. Nothing was changed. */
  | 'invalid'
  /** The new version could not be downloaded. Nothing was changed. */
  | 'download-failed'
  /** The newest version was already installed. Nothing was changed. */
  | 'up-to-date'
  /** The restored world or new version did not load, so the old one is back. */
  | 'undone'
  | 'unknown';

export interface ControlStatus {
  enabled: boolean;
  running: { action: ControlAction; startedAt: string } | null;
  /** The latest finished action since the backend started. */
  last: {
    action: ControlAction;
    outcome: ActionOutcome;
    finishedAt: string;
  } | null;
}

export interface GameControl {
  /** For a game server, or for the VM itself with VM_TARGET. */
  getStatus(target: string): ControlStatus;
  /** Null if the VM does not know it. */
  getGameId(gameId: string): Promise<string | null>;
  /** Returns false if another action is still running. */
  begin(request: ControlRequest): Promise<boolean>;
}

export interface ControlRequest extends ActionRequest {
  action: ControlAction;
  /** Which backup to restore. Needed only for that. */
  backupId?: string;
  /** Games to back up and stop before starting this one. */
  stopFirst?: string[];
}

type ControlCommand =
  GameAction | 'update' | 'reboot-vm' | 'game-id' | `restore ${string}`;
export type RunCommand = (
  command: ControlCommand,
  target: string,
) => Promise<string>;

/** The VM's control account accepts only these commands. */
export const VM_TARGET = 'vm';
/** The VM's control script knows only this game. */
const CONTROLLED_GAMES = ['corekeeper'];
/** Stopping includes a world backup, so it can take a while. */
/** Restoring also waits until the game has loaded. */
const TIMEOUT_MS = 10 * 60_000;
/** Updating also downloads the new version first. */
const UPDATE_TIMEOUT_MS = 60 * 60_000;
const BACKUP_ID = /^\d{8}T\d{6}Z$/;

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
        {
          timeout: command === 'update' ? UPDATE_TIMEOUT_MS : TIMEOUT_MS,
          maxBuffer: 4_096,
          windowsHide: true,
        },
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
  ['error invalid', 'invalid'],
  ['error undone', 'undone'],
  ['error download', 'download-failed'],
  ['error current', 'up-to-date'],
  // The VM's control script is older than this backend.
  ['Not allowed', 'failed'],
]);

export function createGameControl(
  run: RunCommand | undefined,
  store: ActionStore,
  controlledGames = CONTROLLED_GAMES,
): GameControl {
  // One action at a time, whichever it is for.
  let running: (ControlStatus['running'] & { target: string }) | null = null;
  const last = new Map<string, ControlStatus['last']>();

  const isControlled = (gameId: string) =>
    run !== undefined && controlledGames.includes(gameId);

  function send(
    runCommand: RunCommand,
    command: ControlCommand,
    target: string,
  ): Promise<ActionOutcome> {
    return runCommand(command, target).then(
      (answer) => outcomes.get(answer) ?? 'unknown',
      () => 'unknown' as const,
    );
  }

  async function saveResult(id: string, outcome: ActionOutcome): Promise<void> {
    await store.finish(id, outcome).catch((error: unknown) => {
      console.error(
        'Could not record the result:',
        error instanceof Error ? error.message : 'unknown error',
      );
    });
  }

  /** Stops the games in the way, one by one, until something goes wrong. */
  async function makeRoom(
    runCommand: RunCommand,
    request: ControlRequest,
  ): Promise<ActionOutcome> {
    for (const target of request.stopFirst ?? []) {
      const id = await store
        .begin({ ...request, action: 'stop', target })
        .catch(() => undefined);
      if (id === undefined) return 'failed';
      const outcome = await send(runCommand, 'stop', target);
      console.log(`${target} stop: ${outcome}`);
      await saveResult(id, outcome);
      if (outcome !== 'done') return outcome;
    }
    return 'done';
  }

  async function perform(
    runCommand: RunCommand,
    request: ControlRequest,
    command: ControlCommand,
    recordId: string,
  ): Promise<void> {
    const { target, action } = request;
    let outcome = await makeRoom(runCommand, request);
    if (outcome === 'done') outcome = await send(runCommand, command, target);
    last.set(target, {
      action,
      outcome,
      finishedAt: new Date().toISOString(),
    });
    running = null;
    console.log(`${target} ${action}: ${outcome}`);
    await saveResult(recordId, outcome);
  }

  return {
    getStatus(target) {
      if (!run || (target !== VM_TARGET && !isControlled(target))) {
        return { enabled: false, running: null, last: null };
      }
      return {
        enabled: true,
        running:
          running?.target === target
            ? { action: running.action, startedAt: running.startedAt }
            : null,
        last: last.get(target) ?? null,
      };
    },

    async getGameId(gameId) {
      if (!run || !isControlled(gameId)) return null;
      const answer = await run('game-id', gameId);
      return /^[A-Za-z0-9]{8,64}$/.test(answer) ? answer : null;
    },

    async begin(request) {
      const { action, target, backupId, stopFirst = [] } = request;
      const allowed =
        action === 'reboot' ? target === VM_TARGET : isControlled(target);
      if (!run || !allowed || !stopFirst.every(isControlled))
        throw new Error('This cannot be controlled');
      let command: ControlCommand;
      if (action === 'restore') {
        if (!backupId || !BACKUP_ID.test(backupId)) {
          throw new Error('Unknown backup');
        }
        command = `restore ${backupId}`;
      } else {
        command = action === 'reboot' ? 'reboot-vm' : action;
      }
      if (running) return false;
      running = { target, action, startedAt: new Date().toISOString() };
      try {
        // Recorded first: nothing happens without a trace.
        const recordId = await store.begin({
          ...request,
          action: backupId ? `${action}:${backupId}` : action,
        });
        void perform(run, request, command, recordId);
        return true;
      } catch (error) {
        running = null;
        throw error;
      }
    },
  };
}
