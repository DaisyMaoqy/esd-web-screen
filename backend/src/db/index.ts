import { env } from '../config/env.js';
import { PostgresStore } from './postgres.js';
import { MysqlStore } from './mysql.js';
import { MemoryStore } from './memory.js';
import type { Store } from './store.js';

export function createStore(): Store {
  if (env.DB_DRIVER === 'postgres') return new PostgresStore();
  if (env.DB_DRIVER === 'mysql') return new MysqlStore();
  return new MemoryStore();
}
export type { Store } from './store.js';
