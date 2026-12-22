import type { ScreenSnapshot } from '../shared/types.js';
import { logger } from '../shared/logger.js';
import { env } from '../config/env.js';

/**
 * 后台刷新调度：单飞防重叠、失败只记日志不中断进程。
 *
 * 与旧版（固定 setInterval）的区别：每轮结束后按 `nextDelay()` 重新挂定时器，
 * 所以推送周期可以由 CadenceController 按实测采集速度自适应调整。
 * `wake()` 供上游「收到新报文」时唤醒：已有定时器时不再重复安排，
 * 天然把一秒内的多次报文合并成一轮刷新（不会因为 8 条/秒跑 8 次刷新）。
 */
export class Poller {
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;

  constructor(
    private readonly refresh: () => Promise<ScreenSnapshot | null>,
    private readonly afterRefresh?: (s: ScreenSnapshot | null) => Promise<void>,
    /** 下一轮间隔：MQTT 模式返回自适应推送周期，拉模式返回 env 轮询间隔 */
    private readonly nextDelay: () => number = () => env.UPSTREAM_POLL_INTERVAL_MS,
  ) {}

  start(): void {
    this.stopped = false;
    void this.tick();
    logger.info('poller_started', { intervalMs: this.nextDelay() });
  }

  /** 上游有新报文：若当前没有待执行的定时器，就按推送窗口安排一轮 */
  wake(): void {
    if (this.stopped || this.running || this.timer) return;
    this.arm(this.nextDelay());
  }

  private arm(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = undefined; void this.tick(); }, Math.max(50, ms));
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.running) return;
    this.running = true;
    try {
      const s = await this.refresh();
      if (this.afterRefresh) await this.afterRefresh(s);
    } catch (err) {
      logger.error('poller_tick_failed', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      this.running = false;
      if (!this.stopped) this.arm(this.nextDelay());
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    logger.info('poller_stopped');
  }
}
