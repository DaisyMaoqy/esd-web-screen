import type { Server } from 'node:http';
import { env } from './config/env.js';
import { logger } from './shared/logger.js';
import type { AppContext } from './shared/context.js';
import { createStore } from './db/index.js';
import { createUpstreamClient } from './upstream/index.js';
import { Poller } from './upstream/poller.js';
import { ParamGateway } from './upstream/ParamGateway.js';
import { mqttRawLog } from './upstream/rawLog.js';
import { ensureSeedUsers } from './modules/auth/bootstrap.js';
import { EventBus } from './realtime/EventBus.js';
import { SnapshotStore } from './realtime/SnapshotStore.js';
import { SnapshotService } from './realtime/SnapshotService.js';
import { TrendBuffer } from './realtime/TrendBuffer.js';
import { RefreshTokenService } from './middleware/auth.js';
import { FanService } from './modules/fans/fans.service.js';
import { createApp } from './app.js';

async function main(): Promise<void> {
  const store = createStore();
  await store.init();
  await ensureSeedUsers(store);

  const upstream = createUpstreamClient();
  await mqttRawLog.init();
  const params = new ParamGateway(upstream);
  const bus = new EventBus();
  const snapshots = new SnapshotStore();
  const trend = new TrendBuffer(env.TREND_BUFFER_SIZE);
  const snapshotService = new SnapshotService(upstream, store, snapshots, bus, params, trend);
  const refreshTokens = new RefreshTokenService(store);

  const ctx = {} as AppContext;
  Object.assign(ctx, { store, upstream, params, bus, snapshots, snapshotService, refreshTokens, trend });
  ctx.fanService = new FanService(ctx);

  const app = createApp(ctx);
  const server: Server = await new Promise(resolve => {
    const s = app.listen(env.PORT, () => resolve(s));
  });
  logger.info('server_started', { port: env.PORT, nodeEnv: env.NODE_ENV, driver: env.DB_DRIVER, upstream: upstream.name });

  bus.startHeartbeat();
  const poller = new Poller(
    () => snapshotService.refresh(),
    s => ctx.fanService.evaluateAuto(s),
    () => snapshotService.pushIntervalMs,
  );
  poller.start();
  // 推模式：收到新传感器报文就唤醒一轮（窗口内多次报文合并，频率由采集节奏决定）
  upstream.onData?.(() => poller.wake());

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('graceful_shutdown', { signal });
    poller.stop();
    bus.stop();
    server.close(async () => {
      // 推模式适配器（MQTT）需要在退出前断开长连接，避免 Broker 侧残留会话
      if (upstream.close) await upstream.close();
      await mqttRawLog.close();
      await store.close();
      logger.info('shutdown_complete');
      process.exit(0);
    });
    setTimeout(() => { logger.error('shutdown_timeout'); process.exit(1); }, 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (r) => logger.error('unhandled_rejection', { message: String(r) }));
}

main().catch(err => {
  logger.error('startup_failed', { message: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined });
  process.exit(1);
});
