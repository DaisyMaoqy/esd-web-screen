import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';
import { env } from '../../config/env.js';
import { ok } from '../../shared/response.js';

export function healthRoutes(ctx: AppContext): Router {
  const r = Router();
  r.get('/health', (_req, res) => ok(res, { status: 'ok', uptimeSeconds: Math.round(process.uptime()) }));

  r.get('/ready', async (_req, res) => {
    try {
      await ctx.store.ping();
      const s = ctx.snapshots.status();
      const ready = s.ready;
      // 推模式适配器（MQTT）可提供连接与设备在线摘要，供现场联调「一条 curl 看是否打通」
      const upstreamDetail = ctx.upstream.diagnostics?.() ?? undefined;
      res.status(ready ? 200 : 503).json({
        code: ready ? 0 : 503,
        message: ready ? 'ready' : 'waiting_for_first_snapshot',
        data: {
          ...s,
          subscribers: ctx.bus.size,
          upstream: ctx.upstream.name,
          driver: ctx.store.constructor.name,
          authMode: env.AUTH_MODE,
          ...(upstreamDetail ? { upstreamDetail } : {}),
        },
        requestId: res.locals.requestId,
      });
    } catch (err) {
      res.status(503).json({ code: 503, message: 'not_ready', data: { error: err instanceof Error ? err.message : String(err) }, requestId: res.locals.requestId });
    }
  });
  return r;
}
