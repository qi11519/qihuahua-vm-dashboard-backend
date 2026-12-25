import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/password.js';
import { testAppOptions } from '../testing/app-options.js';
import { createFakeAuthStore } from '../testing/fake-auth-store.js';

const ORIGIN = 'https://dashboard.example.com';
const PASSWORD = 'correct horse battery';
const LOGIN = '/api/admin/auth/login';
const LOGOUT = '/api/admin/auth/logout';
const SESSION = '/api/admin/auth/session';
const LOGS = '/api/admin/logs';
const OVERVIEW = '/api/admin/overview';
const GAME_LOGS = '/api/admin/games/corekeeper/logs';

let passwordHash: string;
beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function setup({ isProduction = false, withAccount = true } = {}) {
  const logRequest = vi.fn();
  const fake = createFakeAuthStore(
    withAccount ? { username: 'owner', passwordHash } : undefined,
  );
  const app = createApp(
    testAppOptions({
      authStore: fake.store,
      appOrigin: ORIGIN,
      isProduction,
      logRequest,
    }),
  );
  const login = (body: object = { username: 'owner', password: PASSWORD }) =>
    request(app).post(LOGIN).set('Origin', ORIGIN).send(body);
  return { app, login, logRequest, ...fake };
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
    for (const path of [SESSION, LOGS, GAME_LOGS, '/api/admin/anything']) {
      const response = await request(app).get(path);
      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: 'Login required' });
    }
  });

  it('show the backend and game logs after login', async () => {
    const { app, login } = setup();
    const cookie = cookieFrom(await login());
    const get = (path: string) => request(app).get(path).set('Cookie', cookie);
    for (const path of [LOGS, GAME_LOGS]) {
      expect((await get(path)).body.entries).toEqual([]);
      expect((await get(`${path}?after=-1`)).status).toBe(400);
    }
    expect((await get('/api/admin/games/other/logs')).status).toBe(404);
  });

  it('log changes and failures, without the query string', async () => {
    const { app, login, logRequest } = setup();
    const cookie = cookieFrom(await login());
    await request(app).get(LOGS).set('Cookie', cookie);
    await request(app).get(`${SESSION}?token=private`);
    expect(logRequest.mock.calls).toEqual([
      [`POST ${LOGIN} 200`],
      [`GET ${SESSION} 401`],
    ]);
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

describe('admin overview', () => {
  it('is refused without login', async () => {
    const response = await request(setup().app).get(OVERVIEW);
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: 'Login required' });
  });

  it('shows backups and traffic, or null when unknown', async () => {
    const { app, login } = setup();
    const response = await request(app)
      .get(OVERVIEW)
      .set('Cookie', cookieFrom(await login()));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      backups: null,
      traffic: null,
      updates: null,
      gameUpdates: [],
    });
  });
});

describe('private details', () => {
  it('need the admin login', async () => {
    const { app, login } = setup();
    const cookie = cookieFrom(await login());
    for (const path of [
      '/api/admin/resources',
      '/api/admin/outages',
      '/api/admin/database',
      '/api/admin/docker',
      '/api/admin/games/corekeeper/version',
      '/api/admin/games/corekeeper/memory',
    ]) {
      expect((await request(app).get(path)).status).toBe(401);
      const response = await request(app).get(path).set('Cookie', cookie);
      expect(response.status).toBe(200);
    }
    const unknown = await request(app)
      .get('/api/admin/games/other/memory')
      .set('Cookie', cookie);
    expect(unknown.status).toBe(404);
  });
});
