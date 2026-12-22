import { z } from 'zod';
import { Router } from 'express';
import { ok } from '../../shared/response.js';
import { validateQuery, queryOf } from '../../middleware/validate.js';
import type { EventsService } from './events.service.js';

/**
 * 告警记录查询（对齐桌面工具「报警记录」）：
 * 时间窗 + 厂区 + 等级多选 + 状态，分页由 page / pageSize 换算成 limit / offset。
 */
const q = z.object({
  pointId: z.string().max(64).optional(),
  area: z.string().max(64).optional(),
  level: z.coerce.number().int().min(1).max(3).optional(),
  /** 等级多选：`levels=1,2`（前端胶囊多选） */
  levels: z.string().max(32).optional(),
  status: z.enum(['active', 'closed']).optional(),
  /** 时间窗：按告警开始时间过滤，ISO 字符串 */
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(1000).default(20),
});

const isoOrUndef = (s?: string): string | undefined => {
  if (!s) return undefined;
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
};

export function eventsRoutes(service: EventsService): Router {
  const r = Router();
  r.get('/events', validateQuery(q), async (req, res, next) => {
    try {
      const v = queryOf(req) as z.infer<typeof q>;
      const levels = (v.levels ?? '')
        .split(',')
        .map(s => Number(s.trim()))
        .filter(n => Number.isInteger(n) && n >= 1 && n <= 3);
      const pageSize = v.pageSize;
      const result = await service.list({
        pointId: v.pointId,
        area: v.area,
        level: v.level,
        levels: levels.length ? levels : undefined,
        status: v.status,
        fromTime: isoOrUndef(v.from),
        toTime: isoOrUndef(v.to),
        limit: pageSize,
        offset: (v.page - 1) * pageSize,
      });
      ok(res, { ...result, page: v.page, pageSize });
    } catch (e) { next(e); }
  });
  return r;
}
