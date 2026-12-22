import express, { Router, type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { env } from './config/env.js';
import { requestId } from './middleware/requestId.js';
import { errorHandler, notFoundHandler } from './errors/handler.js';
import type { AppContext } from './shared/context.js';
import { healthRoutes } from './modules/health/health.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { pointsRoutes } from './modules/points/points.routes.js';
import { PointsService } from './modules/points/points.service.js';
import { fansRoutes } from './modules/fans/fans.routes.js';
import { linksRoutes } from './modules/links/links.routes.js';
import { LinkService } from './modules/links/links.service.js';
import { configRoutes } from './modules/config/config.routes.js';
import { eventsRoutes } from './modules/events/events.routes.js';
import { EventsService } from './modules/events/events.service.js';
import { streamRoutes } from './modules/stream/stream.routes.js';
import { usersRoutes } from './modules/users/users.routes.js';
import { diagnosticsRoutes } from './modules/diagnostics/diagnostics.routes.js';

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false }));
  /**
   * 跨域策略（前端端口不固定，故做两层判断）：
   *  1. 命中 CORS_ORIGIN 列表（逗号分隔，精确匹配）→ 放行；
   *  2. Origin 与本次请求的 Host 相同 → 放行（等价同源，浏览器本就不需要 CORS，
   *     但经过 nginx/网关反代时 `proxy_set_header Host $host` 保留的是前端地址，
   *     所以端口从 8080 换成 10001 或其它值也无需改配置）。
   * 其余来源一律拒绝。
   */
  const sameHost = (origin: string, host?: string): boolean => {
    if (!host) return false;
    try { return new URL(origin).host === host; } catch { return false; }
  };
  const corsOptions = (req: express.Request): cors.CorsOptions => ({
    // 注意：这里必须回传 Origin 字符串本身（回 true 会让 cors 不发 ACAO，浏览器仍判定为不允许）
    origin: (origin, cb) => {
      if (!origin) return cb(null, false); // curl / 无 Origin 的请求：不需要 CORS 头
      if (env.corsOrigins.includes(origin)) return cb(null, origin);
      if (sameHost(origin, req.headers.host)) return cb(null, origin);
      cb(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
  });
  app.use((req, res, next) => cors(corsOptions(req))(req, res, next));
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use(requestId);
  app.use(rateLimit({
    windowMs: 60_000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' } },
  }));

  const v1 = Router();
  v1.use(healthRoutes(ctx));
  v1.use(authRoutes(ctx));
  v1.use(usersRoutes(ctx));
  v1.use(diagnosticsRoutes(ctx));
  v1.use(pointsRoutes(ctx, new PointsService(ctx)));
  v1.use(fansRoutes(ctx, ctx.fanService));
  v1.use(linksRoutes(ctx, new LinkService(ctx)));
  v1.use(configRoutes(ctx));
  v1.use(eventsRoutes(new EventsService(ctx)));
  v1.use(streamRoutes(ctx));
  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
