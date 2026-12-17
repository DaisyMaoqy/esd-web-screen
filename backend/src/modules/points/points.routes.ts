import { z } from 'zod';
import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';
import { ok } from '../../shared/response.js';
import { validateQuery, queryOf } from '../../middleware/validate.js';
import { env } from '../../config/env.js';
import { PointsService } from './points.service.js';

const limitQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(12) });

const isoTime = z.string().min(1).refine(v => !Number.isNaN(Date.parse(v)), '时间格式不合法（建议 ISO 8601）');
/** 历史查询：与桌面工具一致，支持近三年、单次最多 HISTORY_MAX_ROWS 条 */
const historyQuery = z.object({
  from: isoTime,
  to: isoTime,
  limit: z.coerce.number().int().min(1).max(env.HISTORY_MAX_ROWS).default(env.HISTORY_MAX_ROWS),
})
  .refine(v => Date.parse(v.from) < Date.parse(v.to), { message: '开始时间必须早于结束时间', path: ['from'] })
  .refine(v => Date.parse(v.to) - Date.parse(v.from) <= 3 * 365 * 24 * 3_600_000,
    { message: '单次查询跨度不超过 3 年', path: ['to'] });

export function pointsRoutes(ctx: AppContext, service: PointsService): Router {
  const r = Router();
  r.get('/points', async (_req, res, next) => { try { ok(res, await service.listPoints()); } catch (e) { next(e); } });
  r.get('/points/:id', async (req, res, next) => { try { ok(res, await service.getPoint(req.params.id)); } catch (e) { next(e); } });
  /** 点位详情弹窗「实时监测」：当前值 + 最近 120 点趋势 + 缓存窗口统计（viewer 可读） */
  r.get('/points/:id/detail', async (req, res, next) => {
    try { ok(res, await service.detail(req.params.id)); } catch (e) { next(e); }
  });
  /** 点位详情弹窗「历史回放」：转发第三方历史接口，本系统不落采样库 */
  r.get('/points/:id/history', validateQuery(historyQuery), async (req, res, next) => {
    try { ok(res, await service.history(req.params.id, queryOf<z.infer<typeof historyQuery>>(req))); }
    catch (e) { next(e); }
  });
  r.get('/overview', async (_req, res, next) => { try { ok(res, await service.overview()); } catch (e) { next(e); } });
  r.get('/snapshot', async (_req, res, next) => { try { ok(res, await service.snapshot()); } catch (e) { next(e); } });
  r.get('/readings', validateQuery(limitQuery), async (req, res, next) => {
    try { ok(res, await service.readings(queryOf<{ limit: number }>(req).limit)); } catch (e) { next(e); }
  });
  r.get('/offline-events', validateQuery(limitQuery), async (req, res, next) => {
    try { ok(res, await service.offlineEvents(queryOf<{ limit: number }>(req).limit)); } catch (e) { next(e); }
  });
  void ctx;
  return r;
}
