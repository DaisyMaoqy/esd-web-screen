import { z } from 'zod';
import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';
import { ok } from '../../shared/response.js';
import { validateBody } from '../../middleware/validate.js';
import { requireAuth, requireRole, type AuthedRequest } from '../../middleware/auth.js';
import { UserService } from './users.service.js';

const createSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'viewer']),
});
const patchSchema = z.object({
  role: z.enum(['admin', 'viewer']).optional(),
  enabled: z.boolean().optional(),
}).refine(v => v.role !== undefined || v.enabled !== undefined, '至少需要提供一个待修改字段');
const passwordSchema = z.object({ password: z.string().min(8).max(128) });

/** 用户管理：整组路由 admin 独占；viewer 的 GET 也返回 403（不泄露账号信息） */
export function usersRoutes(ctx: AppContext): Router {
  const r = Router();
  const service = new UserService(ctx);
  // 此 Router 以 v1.use(usersRoutes) 挂在根上，不能用 r.use() 全局守卫，
  // 否则会拦截所有 /api/v1 路由；改为逐路由显式挂载。
  const admin = [requireAuth(ctx.store), requireRole('admin')];

  r.get('/users', ...admin, async (_req, res, next) => {
    try { ok(res, await service.list()); } catch (e) { next(e); }
  });
  r.post('/users', ...admin, validateBody(createSchema), async (req, res, next) => {
    try { ok(res, await service.create(req.body)); } catch (e) { next(e); }
  });
  r.patch('/users/:id', ...admin, validateBody(patchSchema), async (req: AuthedRequest, res, next) => {
    try { ok(res, await service.update(req.params.id, req.principal?.userId ?? '', req.body)); } catch (e) { next(e); }
  });
  r.put('/users/:id/password', ...admin, validateBody(passwordSchema), async (req, res, next) => {
    try { ok(res, await service.setPassword(req.params.id, req.body.password)); } catch (e) { next(e); }
  });
  r.delete('/users/:id', ...admin, async (req: AuthedRequest, res, next) => {
    try { ok(res, await service.remove(req.params.id, req.principal?.userId ?? '')); } catch (e) { next(e); }
  });
  return r;
}
