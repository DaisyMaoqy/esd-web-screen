import type { Response } from 'express';
import { logger } from '../shared/logger.js';

interface Client {
  id: string;
  res: Response;
  /** 累计因发送缓冲积压而跳过的帧数（降到低水位后清零） */
  skipped: number;
}

/** 高水位：内核发送缓冲积压超过 256KB 就暂停给这个客户端灌新帧（约相当于上千帧快照） */
const HIGH_WATER = 256 * 1024;
/** 低水位：积压回落到 32KB 以下，说明客户端追上来了，恢复正常推送并清零跳过计数 */
const LOW_WATER = 32 * 1024;
/** 硬上限：积压超过 1MB 或连续跳过 300 帧（500ms 档≈2.5 分钟）就断开，让 EventSource 重连 */
const HARD_WATER = 1024 * 1024;
const MAX_SKIP = 300;

/**
 * SSE 广播中心：心跳保活 + 断线清理 + 背压保护；大屏端负责自动重连。
 *
 * 背压保护解决的是：客户端网络慢/页面卡死时，`res.write` 的返回值和积压量长期无人理会，
 * Node 会把待发数据一直堆在进程内存里（每帧快照几 KB，8Hz 下几分钟就能堆到几十 MB），
 * 表现为内存只涨不落、GC 压力变大。
 * 策略：丢帧（大屏只要最新状态，丢中间帧无业务损失）而不是丢内存；积压太狠则主动断开重连。
 */
export class EventBus {
  private readonly clients = new Set<Client>();
  private heartbeat?: NodeJS.Timeout;

  add(res: Response): () => void {
    const id = Math.random().toString(36).slice(2, 10);
    const client: Client = { id, res, skipped: 0 };
    this.clients.add(client);
    res.write(`event: connected\ndata: ${JSON.stringify({ id, ts: new Date().toISOString() })}\n\n`);
    logger.info('sse_connected', { clientId: id, clients: this.clients.size });
    return () => {
      this.clients.delete(client);
      logger.info('sse_disconnected', { clientId: id, clients: this.clients.size });
    };
  }

  broadcast(event: string, data: unknown): void {
    if (this.clients.size === 0) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) {
      const res = c.res;
      if (res.writableEnded || res.destroyed) {
        this.clients.delete(c);
        logger.info('sse_client_gone', { clientId: c.id });
        continue;
      }
      const backlog = res.writableLength;
      // 积压过深：本轮直接跳过，把带宽留给最新的那一帧（状态型数据丢中间帧无损）
      if (backlog > HIGH_WATER) {
        c.skipped += 1;
        if (backlog > HARD_WATER || c.skipped > MAX_SKIP) {
          // 彻底追不上：主动断开，浏览器 EventSource 会自动重连并拿到最新完整快照
          logger.warn('sse_client_dropped', {
            clientId: c.id, backlog, skipped: c.skipped,
            hint: '客户端长期跟不上推送，已断开等待重连',
          });
          this.clients.delete(c);
          try { res.end(); } catch { /* ignore */ }
        }
        continue;
      }
      try {
        res.write(payload);
        if (backlog < LOW_WATER) c.skipped = 0;
      } catch {
        this.clients.delete(c);
      }
    }
  }

  startHeartbeat(ms = 15_000): void {
    this.heartbeat = setInterval(() => {
      for (const c of this.clients) {
        const res = c.res;
        if (res.writableEnded || res.destroyed) { this.clients.delete(c); continue; }
        // 积压仍深时心跳也省掉，避免和业务帧抢同一口缓冲区
        if (res.writableLength > HIGH_WATER) continue;
        try { res.write(': ping\n\n'); } catch { this.clients.delete(c); }
      }
    }, ms);
    this.heartbeat.unref();
  }

  stop(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const c of this.clients) { try { c.res.end(); } catch { /* ignore */ } }
    this.clients.clear();
  }

  get size(): number { return this.clients.size; }
}
