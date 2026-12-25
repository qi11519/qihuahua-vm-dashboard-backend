import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/password.js';
import { testAppOptions } from '../testing/app-options.js';
import { createFakeAuthStore } from '../testing/fake-auth-store.js';

const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct horse battery';
const PATH = '/api/admin/announcement';
const valid = { message: 'Restarting at 9pm', style: 'info', hours: 24 };

async function setup() {
  const announcements = {
    get: vi.fn(async () => ({
      message: 'Hello',
      style: 'info' as const,
      postedAt: new Date(0),
      expiresAt: null,
      // Stands in for something private added later.
      actor: 'do-not-show',
    })),
    post: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  };
  const { store } = createFakeAuthStore({
    username: 'owner',
    passwordHash: await hashPassword(PASSWORD),
  });
  const app = createApp(testAppOptions({ announcements, authStore: store }));
  const login = await request(app)
    .post('/api/admin/auth/login')
    .set('Origin', ORIGIN)
    .send({ username: 'owner', password: PASSWORD });
  const cookie = String(login.headers['set-cookie']?.[0]);
  const put = (body: object) =>
    request(app)
      .put(PATH)
      .set('Origin', ORIGIN)
      .set('Cookie', cookie)
      .send(body);
  return { app, announcements, cookie, put };
}

describe('announcements', () => {
  it('can be read by visitors, without private details', async () => {
    const { app } = await setup();
    const response = await request(app).get('/api/public/announcement');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      announcement: {
        message: 'Hello',
        style: 'info',
        postedAt: '1970-01-01T00:00:00.000Z',
        expiresAt: null,
      },
    });
  });

  it('cannot be changed without login, or from another website', async () => {
    const { app, announcements, cookie } = await setup();
    for (const method of ['put', 'delete'] as const) {
      const visitor = await request(app)[method](PATH).set('Origin', ORIGIN);
      expect(visitor.status).toBe(401);
      const call = request(app)[method](PATH);
      const elsewhere = await call
        .set('Origin', 'https://evil.example')
        .set('Cookie', cookie);
      expect(elsewhere.status).toBe(403);
    }
    expect(announcements.post).not.toHaveBeenCalled();
    expect(announcements.remove).not.toHaveBeenCalled();
  });

  it('are posted and removed by the admin', async () => {
    const { app, announcements, cookie, put } = await setup();
    const posted = await put({ ...valid, message: '  Restarting at 9pm ' });
    expect(posted.status).toBe(204);
    const owner = expect.objectContaining({ actor: 'owner' });
    expect(announcements.post).toHaveBeenCalledWith(valid, owner);

    const removed = await request(app)
      .delete(PATH)
      .set('Origin', ORIGIN)
      .set('Cookie', cookie);
    expect(removed.status).toBe(204);
    expect(announcements.remove).toHaveBeenCalledWith(owner);
  });

  it('are refused when something is wrong', async () => {
    const { announcements, put } = await setup();
    for (const change of [
      { message: '   ' },
      { message: 'a'.repeat(201) },
      { message: 'two\nlines' },
      { style: 'other' },
      { hours: 2 },
      { extra: true },
    ]) {
      expect((await put({ ...valid, ...change })).status).toBe(400);
    }
    expect(announcements.post).not.toHaveBeenCalled();
  });
});
