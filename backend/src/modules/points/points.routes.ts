import { z } from 'zod';
import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';
import { ok } from '../../shared/response.js';
import { validateQuery, queryOf } from '../../middleware/validate.js';
import { PointsService } from './points.service.js';

const limitQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(12) });

export function pointsRoutes(ctx: AppContext, service: PointsService): Router {
  const r = Router();
  r.get('/points', async (_req, res, next) => { try { ok(res, await service.listPoints()); } catch (e) { next(e); } });
  r.get('/points/:id', async (req, res, next) => { try { ok(res, await service.getPoint(req.params.id)); } catch (e) { next(e); } });
  r.get('/overview', async (_req, res, next) => { try { ok(res, await service.overview()); } catch (e) { next(e); } });
  r.get('/snapshot', async (_req, res, next) => { try { ok(res, await service.snapshot()); } catch (e) { next(e); } });
  r.get('/readings', validateQuery(limitQuery), async (req, res, next) => {
    try { ok(res, await service.readings(queryOf<{ limit: number }>(req).limit)); } catch (e) { next(e); }
  });
  r.get('/offline-events', validateQuery(limitQuery), async (req, res, next) => {
    try { ok(res, await service.offlineEvents(queryOf<{ limit: number }>(req).limit)); } catch (e) { next(e); }
  });
  // ctx 保留：未来点位历史转发第三方接口时在此扩展
  void ctx;
  return r;
}
