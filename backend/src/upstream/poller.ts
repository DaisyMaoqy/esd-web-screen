import type { ScreenSnapshot } from '../shared/types.js';
import { logger } from '../shared/logger.js';
import { env } from '../config/env.js';

/** 后台轮询：独立定时器、单飞防重叠、失败只记日志不中断进程 */
export class Poller {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly refresh: () => Promise<ScreenSnapshot | null>,
    private readonly afterRefresh?: (s: ScreenSnapshot | null) => Promise<void>,
    private readonly intervalMs: number = env.UPSTREAM_POLL_INTERVAL_MS,
  ) {}

  start(): void {
    void this.run();
    this.timer = setInterval(() => void this.run(), this.intervalMs);
    this.timer.unref();
    logger.info('poller_started', { intervalMs: this.intervalMs });
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const s = await this.refresh();
      if (this.afterRefresh) await this.afterRefresh(s);
    } catch (err) {
      logger.error('poller_tick_failed', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      this.running = false;
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    logger.info('poller_stopped');
  }
}
