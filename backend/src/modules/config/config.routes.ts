import { z } from 'zod';
import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';
import { ok } from '../../shared/response.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { ConfigService } from './config.service.js';

const configSchema = z.object({
  levels: z.object({
    level1: z.number().int().min(1).max(3000),
    level2: z.number().int().min(1).max(3000),
    level3: z.number().int().min(1).max(3000),
  }),
  buzzer: z.object({
    enabled: z.boolean(), lv1: z.boolean(), lv2: z.boolean(), lv3: z.boolean(),
  }),
});

export function configRoutes(ctx: AppContext): Router {
  const r = Router();
  const service = new ConfigService(ctx);
  const admin = [requireAuth(ctx.store), requireRole('admin')];

  r.get('/config', async (_req, res, next) => { try { ok(res, await service.get()); } catch (e) { next(e); } });
  r.put('/config', ...admin, validateBody(configSchema), async (req, res, next) => {
    try { ok(res, await service.save(req.body)); } catch (e) { next(e); }
  });
  /** 参数来源诊断：第三方接口 / 缓存回退 / 只读，便于现场排障 */
  r.get('/params/state', async (_req, res, next) => {
    try { ok(res, ctx.params.state()); } catch (e) { next(e); }
  });
  return r;
}
