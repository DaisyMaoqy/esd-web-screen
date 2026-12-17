import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';

/** GET /api/v1/stream —— 首帧补发当前快照，之后按轮询周期推送 snapshot / fan / alarm 事件 */
export function streamRoutes(ctx: AppContext): Router {
  const r = Router();
  r.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const remove = ctx.bus.add(res);
    const snapshot = ctx.snapshots.get();
    if (snapshot) res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);

    req.on('close', remove);
  });
  return r;
}
