import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { testAppOptions } from '../testing/app-options.js';
import { createDeploymentReader } from './deployments.js';

const START = Date.parse('2026-12-24T13:00:00Z');

interface Fake {
  status: string;
  conclusion?: string | null;
  jobs?: { name: string; status: string; conclusion: string | null }[];
}

function setup(run: Fake, headers: Record<string, string> = {}) {
  const state = { run, headers, now: START, status: 200 };
  const fetcher = vi.fn(async (url: string) => {
    const body = url.endsWith('/jobs')
      ? { jobs: state.run.jobs ?? [] }
      : {
          workflow_runs: [
            {
              id: 42,
              display_title: 'Feat - Added something',
              head_sha: 'abcdef0'.padEnd(40, '0'),
              status: state.run.status,
              conclusion: state.run.conclusion ?? null,
              run_started_at: '2026-12-24T12:58:00Z',
              updated_at: '2026-12-24T12:59:00Z',
              html_url: 'https://evil.test',
            },
          ],
        };
    const { status, headers } = state;
    return new Response(JSON.stringify(body), { status, headers });
  });
  return {
    state,
    fetcher,
    reader: createDeploymentReader(fetcher, () => state.now),
  };
}

const success = { status: 'completed', conclusion: 'success' };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('deployments', () => {
  it('is for the administrator only', async () => {
    const app = createApp(testAppOptions());
    const response = await request(app).get('/api/admin/deployments');
    expect(response.status).toBe(401);
  });

  it('describes a release that waits for approval', async () => {
    const { reader } = setup({
      status: 'waiting',
      jobs: [
        { name: 'test', ...success },
        { name: 'build', ...success },
        { name: 'deploy', status: 'waiting', conclusion: null },
      ],
    });
    const { projects, checkedAt, stale } = await reader.read(false);
    expect(checkedAt).toBe(new Date(START).toISOString());
    expect(stale).toBe(false);
    expect(projects.map((project) => project.id)).toEqual([
      'backend',
      'frontend',
    ]);
    expect(projects[0]?.steps.map((step) => step.state)).toEqual([
      'done',
      'done',
      'waiting',
    ]);
    expect(projects[0]?.releases?.[0]).toEqual({
      id: 42,
      title: 'Feat - Added something',
      commit: 'abcdef0',
      state: 'waiting',
      startedAt: '2026-12-24T12:58:00Z',
      finishedAt: null,
      url: 'https://github.com/qi11519/qihuahua-vm-dashboard-backend/actions/runs/42',
    });
  });

  it('shows which step failed and which never ran', async () => {
    const { reader } = setup({
      status: 'completed',
      conclusion: 'failure',
      jobs: [{ name: 'test', status: 'completed', conclusion: 'failure' }],
    });
    const [project] = (await reader.read(false)).projects;
    expect(project?.releases?.[0]?.state).toBe('failed');
    expect(project?.steps.map((step) => step.state)).toEqual([
      'failed',
      'skipped',
      'skipped',
    ]);
  });

  it('asks GitHub rarely when idle and more often during a release', async () => {
    const { state, fetcher, reader } = setup(success);
    await Promise.all([reader.read(false), reader.read(false)]);
    expect(fetcher).toHaveBeenCalledTimes(4);
    state.now += 60_000;
    await reader.read(false);
    expect(fetcher).toHaveBeenCalledTimes(4);

    state.run = { status: 'in_progress' };
    await reader.read(true);
    expect(fetcher).toHaveBeenCalledTimes(8);
    state.now += 5_000;
    await reader.read(true);
    expect(fetcher).toHaveBeenCalledTimes(8);
    state.now += 20_000;
    await reader.read(false);
    expect(fetcher).toHaveBeenCalledTimes(12);
  });

  it('checks each minute for approval, but not for hours', async () => {
    const { state, fetcher, reader } = setup({ status: 'waiting' });
    await reader.read(false);
    state.now += 60_000;
    await reader.read(false);
    expect(fetcher).toHaveBeenCalledTimes(8);
    state.now += 600_000;
    await reader.read(false);
    state.now += 60_000;
    await reader.read(false);
    expect(fetcher).toHaveBeenCalledTimes(12);
  });

  it('does not read the steps of a finished release again', async () => {
    const { state, fetcher, reader } = setup(success);
    await reader.read(false);
    state.now += 300_000;
    await reader.read(false);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it('pauses before GitHub refuses more requests', async () => {
    const { state, fetcher, reader } = setup(success, {
      'x-ratelimit-remaining': '5',
      'x-ratelimit-reset': String(START / 1000 + 1800),
    });
    await reader.read(false);
    state.now += 1_000_000;
    expect((await reader.read(true)).stale).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(4);
    state.now += 1_000_000;
    await reader.read(true);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it('keeps the last known releases when GitHub does not answer', async () => {
    const { state, reader } = setup(success);
    await reader.read(false);
    state.status = 500;
    state.now += 300_000;
    const later = await reader.read(false);
    expect(later.stale).toBe(true);
    expect(later.checkedAt).toBe(new Date(START).toISOString());
    expect(later.projects[0]?.releases).toHaveLength(1);
  });
});
