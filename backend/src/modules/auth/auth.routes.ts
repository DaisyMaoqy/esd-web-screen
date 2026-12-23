import { z } from 'zod';
import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';
import { env } from '../../config/env.js';
import { ok } from '../../shared/response.js';
import { unauthorized } from '../../errors/AppError.js';
import { validateBody } from '../../middleware/validate.js';
import { logger } from '../../shared/logger.js';
import { verifyPassword } from '../../shared/password.js';
import { accountByToken, findStaticAccount } from './staticAuth.js';
import {
  clearRefreshCookie, REFRESH_COOKIE, requireAuth,
  setRefreshCookie, signAccessToken, type AuthedRequest,
} from '../../middleware/auth.js';

const loginSchema = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(128) });
const auth = (ctx: AppContext) => requireAuth(ctx.store);
const staticMode = env.AUTH_MODE === 'static';

export function authRoutes(ctx: AppContext): Router {
  const r = Router();

  r.post('/auth/login', validateBody(loginSchema), async (req, res, next) => {
    try {
      const { username, password } = req.body;

      // 静态账密模式：固定账号 + 固定令牌，不查库、不签发 JWT
      if (staticMode) {
        const acc = findStaticAccount(username, password);
        if (!acc) {
          logger.warn('login_failed', { username, mode: 'static' });
          throw unauthorized('用户名或密码错误');
        }
        // 刷新 Cookie 里也放同一个固定令牌，前端刷新页面的既有逻辑照常工作
        setRefreshCookie(res, acc.token, req);
        ok(res, { accessToken: acc.token, expiresIn: 0, username: acc.username, role: acc.role });
        logger.info('login_succeeded', { userId: acc.id, role: acc.role, mode: 'static' });
        return;
      }

      const user = await ctx.store.getUserByUsername(username);
      // 统一错误文案，避免账号枚举；禁用账号与错误口令表现一致
      if (!user || !user.enabled || !(await verifyPassword(password, user.passwordHash))) {
        logger.warn('login_failed', { username });
        throw unauthorized('用户名或密码错误');
      }
      user.lastLoginAt = new Date().toISOString();
      await ctx.store.updateUser(user);
      const refresh = await ctx.refreshTokens.issue(user.id);
      setRefreshCookie(res, refresh, req);
      // 访问令牌只放响应体（前端存内存），刷新令牌只放 httpOnly Cookie
      ok(res, {
        accessToken: signAccessToken(user), expiresIn: 900,
        username: user.username, role: user.role,
      });
      logger.info('login_succeeded', { userId: user.id, role: user.role });
    } catch (e) { next(e); }
  });

  r.post('/auth/refresh', async (req, res, next) => {
    try {
      const token = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      if (!token) throw unauthorized('刷新令牌缺失');

      if (staticMode) {
        const acc = accountByToken(token);
        if (!acc) { clearRefreshCookie(res, req); throw unauthorized('登录状态已失效，请重新登录'); }
        setRefreshCookie(res, acc.token, req);
        ok(res, { accessToken: acc.token, expiresIn: 0, role: acc.role });
        return;
      }

      const rotated = await ctx.refreshTokens.rotate(token);
      if (!rotated) { clearRefreshCookie(res, req); throw unauthorized('刷新令牌已失效，请重新登录'); }
      const user = await ctx.store.getUserById(rotated.userId);
      if (!user || !user.enabled) { clearRefreshCookie(res, req); throw unauthorized('账号已停用，请重新登录'); }
      setRefreshCookie(res, rotated.token, req);
      ok(res, { accessToken: signAccessToken(user), expiresIn: 900, role: user.role });
    } catch (e) { next(e); }
  });

  r.post('/auth/logout', async (req, res, next) => {
    try {
      const token = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      if (token && !staticMode) await ctx.refreshTokens.revoke(token);
      clearRefreshCookie(res, req);
      ok(res, { loggedOut: true });
    } catch (e) { next(e); }
  });

  r.get('/auth/me', auth(ctx), (req: AuthedRequest, res) => {
    ok(res, {
      userId: req.principal?.userId, username: req.principal?.username,
      role: req.principal?.role ?? 'viewer',
    });
  });

  return r;
}
