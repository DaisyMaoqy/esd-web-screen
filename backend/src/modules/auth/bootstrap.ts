import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import type { Store } from '../../db/store.js';
import type { AppUser } from '../../shared/types.js';
import { logger } from '../../shared/logger.js';
import { hashPassword } from '../../shared/password.js';

/**
 * 首次启动用 .env 的 ADMIN_USER/ADMIN_PASSWORD 播种唯一管理员。
 * 播种后口令由用户管理接口接管（存 scrypt 哈希），后续 .env 改密码不再覆盖库中账号。
 */
export async function ensureSeedAdmin(store: Store): Promise<void> {
  const users = await store.listUsers();
  if (users.some(u => u.role === 'admin')) return;
  const now = new Date().toISOString();
  const admin: AppUser = {
    id: randomUUID(),
    username: env.ADMIN_USER,
    passwordHash: await hashPassword(env.ADMIN_PASSWORD),
    role: 'admin', enabled: true, ver: 1,
    createdAt: now, lastLoginAt: null,
  };
  await store.insertUser(admin);
  logger.info('seed_admin_created', { username: admin.username });
}
