import { z } from 'zod';
import { Router } from 'express';
import { ok } from '../../shared/response.js';
import { validateQuery, queryOf } from '../../middleware/validate.js';
import type { EventsService } from './events.service.js';

const q = z.object({
  pointId: z.string().max(64).optional(),
  area: z.string().max(64).optional(),
  level: z.coerce.number().int().min(1).max(3).optional(),
  status: z.enum(['active', 'closed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export function eventsRoutes(service: EventsService): Router {
  const r = Router();
  r.get('/events', validateQuery(q), async (req, res, next) => {
    try { ok(res, await service.list(queryOf(req) as Parameters<EventsService['list']>[0])); } catch (e) { next(e); }
  });
  return r;
}
