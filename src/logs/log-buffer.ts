import { randomUUID } from 'node:crypto';
import { format, stripVTControlCharacters } from 'node:util';

export interface LogEntry {
  id: number;
  at: string;
  level: 'info' | 'warning' | 'error';
  text: string;
}

export interface LogPage {
  /** Changes when the backend restarts, because ids then start again. */
  instance: string;
  entries: LogEntry[];
}

export interface LogBuffer {
  add(level: LogEntry['level'], text: string): void;
  /** Entries after `afterId`, or all of them if the backend has restarted. */
  read(instance: string | undefined, afterId: number): LogPage;
}

const MAX_ENTRIES = 500;
const MAX_LENGTH = 4_000;

/** Hides values that look like secrets. A safety net: never log them anyway. */
export function hideSecrets(text: string): string {
  return text
    .replace(/(:\/\/[^\s:/@]+:)[^\s@]+@/g, '$1[hidden]@')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 [hidden]')
    .replace(
      /((?:password|passwd|secret|token|api[_-]?key|session|cookie)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      '$1[hidden]',
    )
    .replace(/\$argon2\S+/g, '[hidden]');
}

export function createLogBuffer(): LogBuffer {
  const instance = randomUUID();
  const entries: LogEntry[] = [];
  let nextId = 1;

  return {
    add(level, text) {
      const safeText = hideSecrets(stripVTControlCharacters(text));
      entries.push({
        id: nextId++,
        at: new Date().toISOString(),
        level,
        text: safeText.slice(0, MAX_LENGTH),
      });
      if (entries.length > MAX_ENTRIES) entries.shift();
    },
    read(requested, afterId) {
      const isSame = requested === instance;
      return {
        instance,
        entries: isSame
          ? entries.filter((entry) => entry.id > afterId)
          : [...entries],
      };
    },
  };
}

/** Copies everything printed by the backend into the buffer. */
export function captureConsole(buffer: LogBuffer): void {
  const levels = { log: 'info', warn: 'warning', error: 'error' } as const;
  for (const method of ['log', 'warn', 'error'] as const) {
    const print = console[method].bind(console);
    console[method] = (...values: unknown[]) => {
      print(...values);
      buffer.add(levels[method], format(...values));
    };
  }
}
