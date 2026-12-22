import { env } from '../config/env.js';
import { MysqlStore } from './mysql.js';
import { MemoryStore } from './memory.js';
import type { Store } from './store.js';

/**
 * 只保留两种驱动：mysql（第三方交付的正式库）+ memory（本地开发/演示，JSON 落盘）。
 * 早期为兼容写过 PostgreSQL 实现；第三方已确认用 MySQL 8.0，双实现只会让迁移 SQL 与语义长期分叉，已移除。
 */
export function createStore(): Store {
  if (env.DB_DRIVER === 'mysql') return new MysqlStore();
  return new MemoryStore();
}
export type { Store } from './store.js';
