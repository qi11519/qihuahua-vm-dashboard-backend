import type { ServiceReading } from './snapshot.js';

export type ServiceState =
  'running' | 'stopped' | 'failed' | 'changing' | 'not-installed' | 'unknown';

export function toState(reading: ServiceReading | undefined): ServiceState {
  if (!reading) return 'unknown';
  if (reading.load === 'not-found') return 'not-installed';
  switch (reading.active) {
    case 'active':
      return 'running';
    case 'inactive':
      return 'stopped';
    case 'failed':
      return 'failed';
    case 'activating':
    case 'deactivating':
    case 'reloading':
      return 'changing';
    default:
      return 'unknown';
  }
}
