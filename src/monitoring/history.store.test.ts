import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { saveAdminCauses } from '../outages/outage.store.js';
import { createHistoryStore } from './history.store.js';

type Query = (sql: string) => Promise<{ rows: never[] }>;

function setup(query = vi.fn<Query>(async () => ({ rows: [] }))) {
  return { query, store: createHistoryStore({ query } as unknown as Pool) };
}

describe('deleteExpired', () => {
  it('keeps each kind of record for its own time', async () => {
    const { query, store } = setup();
    await store.deleteExpired();
    const deletes = query.mock.calls
      .map(([sql]) => /DELETE FROM (\w+) .*'(\d+ days)'/.exec(sql))
      .filter((match) => match !== null)
      .map(([, table, time]) => [table, time]);
    expect(deletes).toEqual([
      ['metric_sample', '7 days'],
      ['game_sample', '7 days'],
      ['outage', '90 days'],
      ['admin_action', '14 days'],
      ['auth_event', '14 days'],
    ]);
  });

  it('keeps admin actions when their outage causes could not be saved', async () => {
    const query = vi.fn<Query>(async (sql) => {
      if (sql === saveAdminCauses) throw new Error('database down');
      return { rows: [] };
    });
    const { store } = setup(query);
    await expect(store.deleteExpired()).rejects.toThrow('database down');
    expect(query.mock.calls.flat().join()).not.toContain('admin_action WHERE');
  });
});
