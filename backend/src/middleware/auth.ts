import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { forbidden, unauthorized } from '../errors/AppError.js';
import type { Store } from '../db/store.js';
import type { AppUser, UserRole } from '../shared/types.js';
import { accountByToken } from '../modules/auth/staticAuth.js';

export interface AuthPrincipal {
  userId: string;
  username: string;
  role: UserRole;
  ver: number;
}
export interface AuthedRequest extends Request { principal?: AuthPrincipal }

export function sha256(v: string): string {
  return createHash('sha256').update(v).digest('hex');
}

/** access token 携带 role/ver 便于前端分级，但服务端始终以库中最新记录为准（仅 AUTH_MODE=jwt 使用） */
export function signAccessToken(u: AppUser): string {
  return jwt.sign({ sub: u.id, usr: u.username, role: u.role, ver: u.ver, typ: 'access' },
    env.JWT_ACCESS_SECRET ?? '', { expiresIn: '15m' });
}

export function newRefreshToken(): string {
  return randomBytes(48).toString('hex');
}

export function verifyAccessToken(token: string): AuthPrincipal | null {
  try {
    const p = jwt.verify(token, env.JWT_ACCESS_SECRET ?? '') as jwt.JwtPayload;
    if (p.typ !== 'access' || typeof p.sub !== 'string') return null;
    return {
      userId: p.sub,
      username: typeof p.usr === 'string' ? p.usr : '',
      role: p.role === 'admin' ? 'admin' : 'viewer',
      ver: typeof p.ver === 'number' ? p.ver : 1,
    };
  } catch { return null; }
}

/**
 * 鉴权：
 *  - AUTH_MODE=static（默认）：Bearer 就是一个固定令牌，直接映射到固定账号，不验签、不查库；
 *  - AUTH_MODE=jwt：校验 JWT 并回查库中用户状态（禁用/改密/改角色即时生效，防旧令牌提权）。
 * 只读展示接口匿名可访问；写接口在 requireAuth 之后再叠 requireRole('admin')。
 */
export function requireAuth(store: Store) {
  return async (req: AuthedRequest, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const h = req.headers.authorization;
      if (!h?.startsWith('Bearer ')) throw unauthorized();
      const token = h.slice(7);

      if (env.AUTH_MODE === 'static') {
        const acc = accountByToken(token);
        if (!acc) throw unauthorized('令牌无效，请重新登录');
        req.principal = { userId: acc.id, username: acc.username, role: acc.role, ver: 1 };
        next();
        return;
      }

      const principal = verifyAccessToken(token);
      if (!principal) throw unauthorized('访问令牌无效或已过期');
      const user = await store.getUserById(principal.userId);
      if (!user || !user.enabled || user.ver !== principal.ver) {
        throw unauthorized('账号已停用或口令/权限已变更，请重新登录');
      }
      // 库中角色为权威：令牌里的 role 仅用于前端展示
      req.principal = { userId: user.id, username: user.username, role: user.role, ver: user.ver };
      next();
    } catch (e) { next(e); }
  };
}

/** 角色守卫：viewer 只能看展示界面，所有写操作与用户管理要求 admin */
export function requireRole(role: UserRole) {
  return (req: AuthedRequest, _res: Response, next: NextFunction): void => {
    if (!req.principal || req.principal.role !== role) {
      next(forbidden(`需要管理员权限，当前角色：${req.principal?.role ?? 'anonymous（只读）'}`));
      return;
    }
    next();
  };
}

export const REFRESH_COOKIE = 'esd_refresh';
export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 刷新 Cookie 是否带 Secure（见 env.COOKIE_SECURE）：
 * 内网 http://IP:端口 部署时若强制 Secure，浏览器会直接丢弃 Cookie，刷新/重开页面就掉登录；
 * auto 只在请求确实是 HTTPS（含反代 X-Forwarded-Proto）时才加，http 与 https 部署都不用改配置。
 */
function cookieSecure(req?: Request): boolean {
  if (env.COOKIE_SECURE === 'true') return true;
  if (env.COOKIE_SECURE === 'false') return false;
  return Boolean(req?.secure);
}

export function setRefreshCookie(res: Response, token: string, req?: Request): void {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: cookieSecure(req),
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: REFRESH_TTL_MS,
  });
}

export function clearRefreshCookie(res: Response, req?: Request): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: cookieSecure(req),
    sameSite: 'strict',
    path: '/api/v1/auth',
  });
}

/** 服务端存储刷新令牌（哈希），支持轮换与主动失效；user_id 关联 app_user.id */
export class RefreshTokenService {
  constructor(private readonly store: Store) {}
  async issue(userId: string): Promise<string> {
    const token = newRefreshToken();
    await this.store.saveRefreshToken(sha256(token), new Date(Date.now() + REFRESH_TTL_MS).toISOString(), userId);
    return token;
  }
  async rotate(token: string): Promise<{ token: string; userId: string } | null> {
    const hash = sha256(token);
    const userId = await this.store.takeRefreshToken(hash);
    if (!userId) return null;
    return { token: await this.issue(userId), userId };
  }
  async revoke(token: string): Promise<void> {
    await this.store.deleteRefreshToken(sha256(token));
  }
}
