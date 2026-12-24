import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/password.js';
import {
  createFakeAuthStore,
  emptyHistory,
} from '../testing/fake-auth-store.js';

const ORIGIN = 'https://dashboard.example.com';
const PASSWORD = 'correct horse battery';
const LOGIN = '/api/admin/auth/login';
const LOGOUT = '/api/admin/auth/logout';
const SESSION = '/api/admin/auth/session';
const OVERVIEW = '/api/admin/monitoring/overview';
const HISTORY = '/api/admin/monitoring/history?range=1h';

let passwordHash: string;
beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function setup({ isProduction = false, withAccount = true } = {}) {
  const fake = createFakeAuthStore(
    withAccount ? { username: 'owner', passwordHash } : undefined,
  );
  const app = createApp({
    checkDatabase: async () => undefined,
    authStore: fake.store,
    appOrigin: ORIGIN,
    isProduction,
    monitor: { getOverview: () => ({ status: 'unavailable' }) },
    history: { getHistory: async () => emptyHistory },
  });
  const login = (body: object = { username: 'owner', password: PASSWORD }) =>
    request(app).post(LOGIN).set('Origin', ORIGIN).send(body);
  return { app, login, ...fake };
}

function cookieFrom(response: request.Response): string {
  return String(response.headers['set-cookie']?.[0]);
}

describe('login', () => {
  it('logs in, then recognises the session', async () => {
    const { app, login, events } = setup();
    const response = await login();
    expect(response.status).toBe(200);
    expect(response.body.username).toBe('owner');
    expect(JSON.stringify(response.body)).not.toContain('argon2');

    const session = await request(app)
      .get(SESSION)
      .set('Cookie', cookieFrom(response));
    expect(session.status).toBe(200);
    expect(session.headers['cache-control']).toBe('no-store');
    expect(events.map((item) => item.event)).toEqual(['login_succeeded']);
  });

  it('sets a protected cookie that lasts 12 hours', async () => {
    const development = cookieFrom(await setup().login());
    expect(development).toMatch(/^session=.*HttpOnly.*SameSite=Strict/);

    const before = Date.now();
    const response = await setup({ isProduction: true }).login();
    expect(cookieFrom(response)).toMatch(
      /^__Host-session=.*Path=\/;.*HttpOnly; Secure; SameSite=Strict/,
    );
    const hours =
      (Date.parse(response.body.expiresAt) - before) / (60 * 60 * 1000);
    expect(hours).toBeCloseTo(12, 1);
  });

  it('stores only a hash of the session token', async () => {
    const { login, sessions } = setup();
    const token = cookieFrom(await login()).split(/[=;]/)[1];
    expect(sessions.size).toBe(1);
    expect([...sessions.keys()]).not.toContain(token);
  });

  it('gives the same answer for a wrong password, wrong username or no account', async () => {
    const wrongPassword = await setup().login({
      username: 'owner',
      password: 'wrong',
    });
    const wrongUsername = await setup().login({
      username: 'other',
      password: PASSWORD,
    });
    const noAccount = await setup({ withAccount: false }).login();
    for (const response of [wrongPassword, wrongUsername, noAccount]) {
      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        error: 'Incorrect username or password',
      });
      expect(response.headers['set-cookie']).toBeUndefined();
    }
  });

  it('records failures without the password', async () => {
    const { login, events } = setup();
    await login({ username: 'owner', password: 'wrong-secret' });
    expect(events[0]?.event).toBe('login_failed');
    expect(JSON.stringify(events)).not.toContain('wrong-secret');
  });

  it('blocks further attempts after 10 failures', async () => {
    const { login } = setup();
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await login({ username: 'owner', password: 'x' })).status).toBe(
        401,
      );
    }
    expect((await login()).status).toBe(429);
  });

  it('rejects bad input without logging it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { app, login } = setup();
    expect((await login({ username: 'owner' })).status).toBe(400);
    const broken = await request(app)
      .post(LOGIN)
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .send('{"password":"secret-value"');
    expect(broken.status).toBe(400);
    expect(broken.body).toEqual({ error: 'Invalid request' });
    expect(log).not.toHaveBeenCalled();
  });
});

describe('requests from other websites', () => {
  it.each([undefined, 'null', 'https://evil.example'])(
    'rejects a login from origin %s',
    async (origin) => {
      const { app, events } = setup();
      const call = request(app).post(LOGIN);
      if (origin) call.set('Origin', origin);
      const response = await call.send({
        username: 'owner',
        password: PASSWORD,
      });
      expect(response.status).toBe(403);
      expect(events).toEqual([]);
    },
  );

  it('does not let another website log the admin out', async () => {
    const { app, login, sessions } = setup();
    const cookie = cookieFrom(await login());
    const response = await request(app).post(LOGOUT).set('Cookie', cookie);
    expect(response.status).toBe(403);
    expect(sessions.size).toBe(1);
  });
});

describe('private routes', () => {
  it('require login, including routes that do not exist', async () => {
    const { app } = setup();
    for (const path of [SESSION, OVERVIEW, HISTORY, '/api/admin/anything']) {
      const response = await request(app).get(path);
      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'Login required' });
    }
  });

  it('show the VM overview after login', async () => {
    const { app, login } = setup();
    const response = await request(app)
      .get(OVERVIEW)
      .set('Cookie', cookieFrom(await login()));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'unavailable' });
  });

  it('show history after login, for known ranges only', async () => {
    const { app, login } = setup();
    const cookie = cookieFrom(await login());
    const get = (path: string) => request(app).get(path).set('Cookie', cookie);
    expect((await get(HISTORY)).body.points).toEqual([]);
    expect((await get(HISTORY.replace('1h', '1y'))).status).toBe(400);
    expect((await get(HISTORY.split('?')[0]!)).status).toBe(400);
  });

  it('reject made-up and expired sessions', async () => {
    const { app, login, sessions } = setup();
    const madeUp = await request(app)
      .get(SESSION)
      .set('Cookie', `session=${'a'.repeat(43)}`);
    expect(madeUp.status).toBe(401);

    const cookie = cookieFrom(await login());
    for (const key of sessions.keys()) sessions.set(key, new Date(0));
    const expired = await request(app).get(SESSION).set('Cookie', cookie);
    expect(expired.status).toBe(401);
  });

  it('reject a session after logout', async () => {
    const { app, login, events } = setup();
    const cookie = cookieFrom(await login());
    const logout = await request(app)
      .post(LOGOUT)
      .set('Origin', ORIGIN)
      .set('Cookie', cookie);
    expect(logout.status).toBe(204);
    const after = await request(app).get(SESSION).set('Cookie', cookie);
    expect(after.status).toBe(401);
    expect(events.at(-1)?.event).toBe('logout');
  });
});
