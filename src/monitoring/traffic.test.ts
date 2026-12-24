import { describe, expect, it } from 'vitest';
import { monthOf } from './traffic.store.js';

describe('traffic month', () => {
  it('changes at midnight in Malaysia', () => {
    expect(monthOf(new Date('2026-12-31T15:59:59Z'))).toBe('2026-12-01');
    expect(monthOf(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01');
  });
});
