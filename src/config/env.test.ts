import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';

const valid = {
  NODE_ENV: 'development',
  DB_HOST: '127.0.0.1',
  DB_PORT: '5433',
  DB_NAME: 'dashboard_dev',
  DB_USER: 'dashboard_dev',
  DB_PASSWORD: 'test-only-value',
};

describe('loadEnv', () => {
  it('accepts valid settings and listens on loopback by default', () => {
    expect(loadEnv(valid)).toMatchObject({
      HOST: '127.0.0.1',
      PORT: 3000,
      DB_PORT: 5433,
    });
  });

  it('names a missing setting', () => {
    expect(() => loadEnv({ ...valid, DB_PASSWORD: undefined })).toThrow(
      /DB_PASSWORD/,
    );
  });

  it('rejects the placeholder password', () => {
    expect(() => loadEnv({ ...valid, DB_PASSWORD: 'replace-me' })).toThrow(
      /must be set/,
    );
  });

  it('never includes the password in an error', () => {
    expect(() => loadEnv({ ...valid, DB_PORT: 'bad' })).toThrow(
      expect.not.objectContaining({
        message: expect.stringContaining(valid.DB_PASSWORD),
      }),
    );
  });

  it('refuses the PROD database outside production', () => {
    expect(() => loadEnv({ ...valid, DB_NAME: 'dashboard_prod' })).toThrow(
      /PROD database/,
    );
    expect(() => loadEnv({ ...valid, DB_USER: 'dashboard_prod' })).toThrow(
      /PROD database/,
    );
  });

  it('refuses to control the real game server outside production', () => {
    expect(() => loadEnv({ ...valid, CONTROL_SOURCE: 'ssh' })).toThrow(
      /CONTROL_SOURCE/,
    );
  });

  it('requires an exact https frontend address in production', () => {
    const production = { ...valid, NODE_ENV: 'production' };
    expect(() => loadEnv(production)).toThrow(/https/);
    expect(() =>
      loadEnv({ ...production, APP_ORIGIN: 'https://example.com/' }),
    ).toThrow(/trailing slash/);
    expect(
      loadEnv({ ...production, APP_ORIGIN: 'https://example.com' }).APP_ORIGIN,
    ).toBe('https://example.com');
  });
});
