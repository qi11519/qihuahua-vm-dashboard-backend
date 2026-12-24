import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import type { DatabaseCheck } from './health/health.router.js';
import {
  createFakeAuthStore,
  emptyHistory,
} from './testing/fake-auth-store.js';

function appWith(checkDatabase: DatabaseCheck) {
  return createApp({
    checkDatabase,
    authStore: createFakeAuthStore().store,
    appOrigin: 'http://localhost:5173',
    isProduction: false,
    monitor: { getOverview: () => ({ status: 'unavailable' }) },
    history: { getHistory: async () => emptyHistory },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/health', () => {
  it('reports ok when the database answers', async () => {
    const app = appWith(async () => undefined);
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', database: 'available' });
  });

  it('reports unavailable without leaking the reason', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = appWith(async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.1');
    });
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: 'degraded',
      database: 'unavailable',
    });
  });
});

it('returns 404 for unknown routes', async () => {
  const app = appWith(async () => undefined);
  const response = await request(app).get('/nope');
  expect(response.status).toBe(404);
  expect(response.body).toEqual({ error: 'Not found' });
});
