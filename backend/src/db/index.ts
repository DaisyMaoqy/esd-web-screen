import { env } from '../config/env.js';
import { PostgresStore } from './postgres.js';
import { MemoryStore } from './memory.js';
import type { Store } from './store.js';

export function createStore(): Store {
  return env.DB_DRIVER === 'postgres' ? new PostgresStore() : new MemoryStore();
}
export type { Store } from './store.js';
