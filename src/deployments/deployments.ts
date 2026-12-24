import { z } from 'zod';

export type StepState =
  'pending' | 'running' | 'waiting' | 'done' | 'failed' | 'skipped';
export type ReleaseState =
  'running' | 'waiting' | 'live' | 'failed' | 'cancelled';

export interface Release {
  id: number;
  title: string;
  commit: string;
  /** "waiting" means it needs approval on GitHub. */
  state: ReleaseState;
  startedAt: string;
  /** Null while it is still going. */
  finishedAt: string | null;
  url: string;
}

export interface Project {
  id: string;
  name: string;
  /** Newest first. Null when GitHub could not be read yet. */
  releases: Release[] | null;
  /** The steps of the newest release. */
  steps: { name: string; state: StepState }[];
}

export interface Deployments {
  /** When GitHub last answered for every project. */
  checkedAt: string | null;
  /** True when the newest check failed, so this may be out of date. */
  stale: boolean;
  projects: Project[];
}

export interface DeploymentReader {
  /** `fresh` asks for a new check, unless one was made moments ago. */
  read(fresh: boolean): Promise<Deployments>;
}

const OWNER = 'qi11519';
/** Only these repositories are ever read. */
const registeredProjects = [
  { id: 'backend', name: 'Backend', repo: 'qihuahua-vm-dashboard-backend' },
  { id: 'frontend', name: 'Frontend', repo: 'qihuahua-vm-dashboard-frontend' },
];
/** Job names in .github/workflows/deploy.yml, in order. */
const releaseSteps = [
  { job: 'test', name: 'Test' },
  { job: 'build', name: 'Build' },
  { job: 'deploy', name: 'Deploy' },
];

const SECOND = 1_000;
const FRESH_AFTER_MS = 10 * SECOND;
const RUNNING_EVERY_MS = 20 * SECOND;
const WAITING_EVERY_MS = 60 * SECOND;
/** After this long without approval, it is checked as rarely as when idle. */
const WAITING_FOR_MS = 600 * SECOND;
const IDLE_EVERY_MS = 240 * SECOND;
/** Without a login, GitHub allows 60 requests an hour. Keeps a few spare. */
const SPARE_REQUESTS = 6;

const runsSchema = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number().int().positive(),
      display_title: z.string(),
      head_sha: z.string().regex(/^[0-9a-f]{40}$/),
      status: z.string().nullable(),
      conclusion: z.string().nullable(),
      run_started_at: z.iso.datetime(),
      updated_at: z.iso.datetime(),
    }),
  ),
});
const jobsSchema = z.object({
  jobs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
    }),
  ),
});
type Run = z.infer<typeof runsSchema>['workflow_runs'][number];
type Job = z.infer<typeof jobsSchema>['jobs'][number];

function releaseState({ status, conclusion }: Run): ReleaseState {
  if (status === 'waiting') return 'waiting';
  if (status !== 'completed') return 'running';
  if (conclusion === 'success') return 'live';
  return conclusion === 'cancelled' ? 'cancelled' : 'failed';
}

function stepState(job: Job | undefined, runIsOver: boolean): StepState {
  if (!job) return runIsOver ? 'skipped' : 'pending';
  if (job.status === 'waiting') return 'waiting';
  if (job.status === 'in_progress') return 'running';
  if (job.status !== 'completed') return 'pending';
  if (job.conclusion === 'success') return 'done';
  return job.conclusion === 'skipped' || job.conclusion === 'cancelled'
    ? 'skipped'
    : 'failed';
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export function createDeploymentReader(
  fetcher: Fetcher = fetch,
  now: () => number = Date.now,
): DeploymentReader {
  let current: Deployments = {
    checkedAt: null,
    stale: false,
    projects: registeredProjects.map(({ id, name }) => ({
      id,
      name,
      releases: null,
      steps: [],
    })),
  };
  let attemptedAt = -Infinity;
  let pausedUntil = 0;
  let inProgress: Promise<void> | undefined;

  async function request(repo: string, path: string): Promise<unknown> {
    const response = await fetcher(
      `https://api.github.com/repos/${OWNER}/${repo}/actions/${path}`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'server-dashboard',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(8 * SECOND),
      },
    );
    const remaining = response.headers.get('x-ratelimit-remaining');
    const resetAt = Number(response.headers.get('x-ratelimit-reset')) * SECOND;
    if (remaining !== null && Number(remaining) <= SPARE_REQUESTS && resetAt) {
      pausedUntil = resetAt;
    }
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return response.json();
  }

  async function readProject(
    project: (typeof registeredProjects)[number],
  ): Promise<Project> {
    const { id, name, repo } = project;
    const { workflow_runs: runs } = runsSchema.parse(
      await request(repo, 'runs?branch=production&per_page=5'),
    );
    const releases = runs.map((run): Release => {
      const state = releaseState(run);
      const isOver = state !== 'running' && state !== 'waiting';
      return {
        id: run.id,
        title: run.display_title.slice(0, 200),
        commit: run.head_sha.slice(0, 7),
        state,
        startedAt: run.run_started_at,
        finishedAt: isOver ? run.updated_at : null,
        url: `https://github.com/${OWNER}/${repo}/actions/runs/${run.id}`,
      };
    });

    const [newest] = releases;
    if (!newest) return { id, name, releases, steps: [] };
    // A finished release does not change, so its steps are not read again.
    const known = current.projects.find((item) => item.id === id);
    const [before] = known?.releases ?? [];
    if (
      known &&
      newest.finishedAt !== null &&
      before?.id === newest.id &&
      before.finishedAt === newest.finishedAt
    ) {
      return { id, name, releases, steps: known.steps };
    }
    const { jobs } = jobsSchema.parse(
      await request(repo, `runs/${newest.id}/jobs`),
    );
    const steps = releaseSteps.map((step) => ({
      name: step.name,
      state: stepState(
        jobs.find((job) => job.name === step.job),
        newest.finishedAt !== null,
      ),
    }));
    return { id, name, releases, steps };
  }

  async function check(): Promise<void> {
    attemptedAt = now();
    const results = await Promise.allSettled(
      registeredProjects.map((project) => readProject(project)),
    );
    const failed = results.some((result) => result.status === 'rejected');
    current = {
      checkedAt: failed ? current.checkedAt : new Date(now()).toISOString(),
      stale: failed,
      // Keeps what was known about a project that could not be read.
      projects: current.projects.map((project, index) => {
        const result = results[index];
        return result?.status === 'fulfilled' ? result.value : project;
      }),
    };
    for (const result of results) {
      if (result.status === 'rejected') {
        const { reason } = result;
        console.error(
          'Could not read releases from GitHub:',
          reason instanceof z.ZodError
            ? 'unexpected answer'
            : reason instanceof Error
              ? reason.message
              : 'unknown error',
        );
      }
    }
  }

  /** How long to wait between checks, given what is going on. */
  function pace(): number {
    const newest = current.projects.flatMap(
      ({ releases }) => releases?.slice(0, 1) ?? [],
    );
    if (newest.some(({ state }) => state === 'running')) {
      return RUNNING_EVERY_MS;
    }
    const isWaiting = newest.some(
      ({ state, startedAt }) =>
        state === 'waiting' && now() - Date.parse(startedAt) < WAITING_FOR_MS,
    );
    return isWaiting ? WAITING_EVERY_MS : IDLE_EVERY_MS;
  }

  return {
    async read(fresh) {
      const isDue = now() - attemptedAt >= (fresh ? FRESH_AFTER_MS : pace());
      if (isDue && !inProgress && now() < pausedUntil) {
        return { ...current, stale: true };
      }
      // Requests that arrive together share one check.
      if (isDue) {
        inProgress ??= check().finally(() => (inProgress = undefined));
      }
      await inProgress;
      return current;
    },
  };
}
