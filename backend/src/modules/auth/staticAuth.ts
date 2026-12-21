import { timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';
import type { PublicUser, UserRole } from '../../shared/types.js';

/**
 * 静态账密（2026-12-21 用户决定）
 *
 * - 本地与生产当前都用固定账密，**不读写 app_user 表、不签发 JWT**；
 * - 数据库只存告警 / 审计 / 链路与风机配置；
 * - 「生产用写库账密 + JWT」是后续动作，届时把 AUTH_MODE 改成 jwt 即可，业务与前端零改动。
 *
 * 口令刻意写得简单好记（现场要能口头交代），安全性靠内网隔离；
 * 若要更强，改这里或改成从 env 读——但决策是"先用固定值"，所以直接写在代码里。
 */
export interface StaticAccount {
  id: string;
  username: string;
  password: string;
  role: UserRole;
  /** 该账号在 Authorization: Bearer 中使用的固定令牌 */
  token: string;
}

export const STATIC_ACCOUNTS: readonly StaticAccount[] = [
  { id: 'static-admin', username: 'admin', password: 'admin123', role: 'admin', token: env.STATIC_ADMIN_TOKEN },
  { id: 'static-viewer', username: 'viewer', password: 'viewer123', role: 'viewer', token: env.STATIC_VIEWER_TOKEN },
];

const safeEqual = (a: string, b: string): boolean => {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

/** 校验账号口令；不区分"账号不存在"与"口令错误"，避免账号枚举 */
export function findStaticAccount(username: string, password: string): StaticAccount | null {
  const acc = STATIC_ACCOUNTS.find(a => a.username === username);
  if (!acc) return null;
  return safeEqual(password, acc.password) ? acc : null;
}

/** 按 Bearer 令牌反查账号（静态模式下的鉴权入口） */
export function accountByToken(token: string): StaticAccount | null {
  return STATIC_ACCOUNTS.find(a => safeEqual(token, a.token)) ?? null;
}

/** 用户管理接口在静态模式下展示这两个固定账号（只读） */
export function staticPublicUsers(): PublicUser[] {
  const createdAt = '2026-12-21T00:00:00.000Z';
  return STATIC_ACCOUNTS.map(a => ({
    id: a.id,
    username: a.username,
    role: a.role,
    enabled: true,
    ver: 1,
    createdAt,
    lastLoginAt: null,
  }));
}