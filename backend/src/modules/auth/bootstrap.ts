import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import type { Store } from '../../db/store.js';
import type { AppUser, UserRole } from '../../shared/types.js';
import { logger } from '../../shared/logger.js';
import { hashPassword } from '../../shared/password.js';

/**
 * 首次启动用 .env 的 ADMIN_USER/ADMIN_PASSWORD 与 VIEWER_USER/VIEWER_PASSWORD 播种管理员和只读账号。
 * **仅 AUTH_MODE=jwt 时执行**；static 模式账号固定，不碰用户表。
 * 按角色分别判断：某角色已存在则跳过，便于老库升级后自动补种 viewer。
 * 播种后口令由用户管理接口接管（存 scrypt 哈希），后续 .env 改密码不再覆盖库中账号。
 */
export async function ensureSeedUsers(store: Store): Promise<void> {
  if (env.AUTH_MODE === 'static') {
    // 静态账密模式：账号固定为 admin/admin123、viewer/viewer123，不写用户表
    logger.info('seed_skipped_static_auth', { hint: 'AUTH_MODE=static，用户表不参与登录；后续切 jwt 再播种' });
    return;
  }
  const users = await store.listUsers();
  if (!users.some(u => u.role === 'admin')) {
    await seedUser(store, env.ADMIN_USER, env.ADMIN_PASSWORD ?? '', 'admin');
  }
  if (!users.some(u => u.role === 'viewer')) {
    await seedUser(store, env.VIEWER_USER, env.VIEWER_PASSWORD, 'viewer');
  }
}

async function seedUser(store: Store, username: string, password: string, role: UserRole): Promise<void> {
  const user: AppUser = {
    id: randomUUID(),
    username,
    passwordHash: await hashPassword(password),
    role, enabled: true, ver: 1,
    createdAt: new Date().toISOString(), lastLoginAt: null,
  };
  await store.insertUser(user);
  logger.info(`seed_${role}_created`, { username });
}
