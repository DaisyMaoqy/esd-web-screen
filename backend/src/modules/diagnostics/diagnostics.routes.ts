import { Router } from 'express';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { ok } from '../../shared/response.js';
import type { AppContext } from '../../shared/context.js';
import { mqttRawLog } from '../../upstream/rawLog.js';

/**
 * 诊断接口：查看 MQTT 原始报文日志（溯源排查用，仅管理员）。
 * GET /api/v1/diagnostics/mqtt-raw?lines=200
 * - 只从文件尾部读最后 256KB，不会把整份日志读进内存；
 * - 返回 { enabled, file, writtenBytes, dropped, lines }，lines 是原始 JSONL 行（前端/人眼都能看）。
 */
export function diagnosticsRoutes(ctx: AppContext): Router {
  const r = Router();
  const admin = [requireAuth(ctx.store), requireRole('admin')];

  r.get('/diagnostics/mqtt-raw', ...admin, async (req, res, next) => {
    try {
      const lines = Number(req.query.lines ?? 200);
      const tail = await mqttRawLog.tail(Number.isFinite(lines) ? lines : 200);
      ok(res, { ...mqttRawLog.stats, ...tail });
    } catch (e) { next(e); }
  });

  return r;
}
