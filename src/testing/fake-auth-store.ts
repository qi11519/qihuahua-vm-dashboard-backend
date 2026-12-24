import type { AdminAccount, AuthEvent, AuthStore } from '../auth/auth.store.js';

/** In-memory AuthStore, so tests need no database. */
export function createFakeAuthStore(account?: AdminAccount) {
  let current = account;
  const sessions = new Map<string, Date>();
  const events: AuthEvent[] = [];

  const store: AuthStore = {
    getAccount: async () => current,
    createAccount: async (created) => {
      if (current) return false;
      current = created;
      return true;
    },
    resetPassword: async (passwordHash) => {
      if (!current) return false;
      current = { ...current, passwordHash };
      sessions.clear();
      return true;
    },
    createSession: async (tokenHash, expiresAt) => {
      sessions.set(tokenHash.toString('hex'), expiresAt);
    },
    getSession: async (tokenHash) => {
      const expiresAt = sessions.get(tokenHash.toString('hex'));
      if (!current || !expiresAt || expiresAt <= new Date()) return undefined;
      return { username: current.username, expiresAt };
    },
    deleteSession: async (tokenHash) =>
      sessions.delete(tokenHash.toString('hex')),
    recordEvent: async (event) => {
      events.push(event);
    },
  };

  return { store, sessions, events };
}
