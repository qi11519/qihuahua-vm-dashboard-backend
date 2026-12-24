import { describe, expect, it } from 'vitest';
import { createLogBuffer, hideSecrets } from './log-buffer.js';

describe('log buffer', () => {
  it('returns only new entries, or everything after a restart', () => {
    const buffer = createLogBuffer();
    buffer.add('info', 'one');
    buffer.add('error', 'two');
    const { instance, entries } = buffer.read(undefined, 0);
    expect(entries.map((entry) => entry.text)).toEqual(['one', 'two']);
    expect(buffer.read(instance, 1).entries).toMatchObject([
      { id: 2, level: 'error', text: 'two' },
    ]);
    expect(buffer.read('older-instance', 99).entries).toHaveLength(2);
  });

  it('keeps a limited amount and removes terminal colour codes', () => {
    const buffer = createLogBuffer();
    for (let count = 0; count < 600; count++) buffer.add('info', `n${count}`);
    buffer.add('info', `\u001b[31m${'x'.repeat(5000)}`);
    const { entries } = buffer.read(undefined, 0);
    expect(entries).toHaveLength(500);
    expect(entries.at(-1)?.text).toBe('x'.repeat(4000));
  });

  it.each([
    ['password=hunter22 next', 'password=[hidden] next'],
    ['{"password":"a b c","x":1}', '{"password":[hidden],"x":1}'],
    ['postgres://user:hunter22@host/db', 'postgres://user:[hidden]@host/db'],
    ['Authorization: Bearer abc.def', 'Authorization: Bearer [hidden]'],
    ['hash $argon2id$v=19$abc', 'hash [hidden]'],
    ['Backend running', 'Backend running'],
  ])('hides secrets in %s', (input, expected) => {
    expect(hideSecrets(input)).toBe(expected);
  });
});
