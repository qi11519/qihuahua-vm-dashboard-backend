import type { ResourceUse } from '../monitoring/resources.js';
import type { ServiceState } from '../monitoring/service-state.js';
import type { ContainerReading, Snapshot } from '../monitoring/snapshot.js';

export interface Container {
  name: string;
  image: string;
  state: ServiceState;
  /** When it last started, if it is running. */
  runningSince: string | null;
  /** When it last stopped, if it is not running. */
  stoppedAt: string | null;
  /** How often Docker restarted it by itself. */
  restarts: number;
  /** When its software was built. */
  builtAt: string | null;
  cpuPercent: number | null;
  memoryBytes: number | null;
}

export interface DockerDetails {
  version: string;
  /** The VM looks once a minute. */
  checkedAt: string;
  containers: Container[];
}

/** Ended normally, or because it was asked to stop. */
const cleanExitCodes = [0, 143];

function toContainerState({ status, exitCode }: ContainerReading) {
  const states: Record<string, ServiceState> = {
    running: 'running',
    paused: 'stopped',
    exited: cleanExitCodes.includes(exitCode) ? 'stopped' : 'failed',
    dead: 'failed',
    created: 'changing',
    restarting: 'changing',
    removing: 'changing',
  };
  return states[status] ?? 'unknown';
}

const toIso = (seconds: number) =>
  seconds > 0 ? new Date(seconds * 1000).toISOString() : null;

/** Null before the VM shares it. */
export function buildDocker(
  { docker }: Snapshot,
  resources: ResourceUse[],
): DockerDetails | null {
  if (!docker) return null;
  return {
    version: docker.version,
    checkedAt: new Date(docker.checkedAtSeconds * 1000).toISOString(),
    containers: docker.containers.map((container) => {
      const state = toContainerState(container);
      const isRunning = state === 'running';
      const use = resources.find(({ id }) =>
        [`docker-${container.id}.scope`, container.name].includes(id),
      );
      return {
        name: container.name,
        image: container.image,
        state,
        runningSince: isRunning ? toIso(container.startedSeconds) : null,
        stoppedAt: isRunning ? null : toIso(container.stoppedSeconds),
        restarts: container.restarts,
        builtAt: toIso(container.builtSeconds),
        cpuPercent: isRunning ? (use?.cpuPercent ?? null) : null,
        memoryBytes: (isRunning && use?.memoryBytes) || null,
      };
    }),
  };
}
