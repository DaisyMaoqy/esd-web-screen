import type { Response } from 'express';
import { logger } from '../shared/logger.js';

interface Client { id: string; res: Response }

/** SSE 广播中心：心跳保活 + 断线清理；大屏端负责自动重连 */
export class EventBus {
  private readonly clients = new Set<Client>();
  private heartbeat?: NodeJS.Timeout;

  add(res: Response): () => void {
    const id = Math.random().toString(36).slice(2, 10);
    const client: Client = { id, res };
    this.clients.add(client);
    res.write(`event: connected\ndata: ${JSON.stringify({ id, ts: new Date().toISOString() })}\n\n`);
    logger.info('sse_connected', { clientId: id, clients: this.clients.size });
    return () => {
      this.clients.delete(client);
      logger.info('sse_disconnected', { clientId: id, clients: this.clients.size });
    };
  }

  broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) {
      try { c.res.write(payload); }
      catch { this.clients.delete(c); }
    }
  }

  startHeartbeat(ms = 15_000): void {
    this.heartbeat = setInterval(() => {
      for (const c of this.clients) {
        try { c.res.write(': ping\n\n'); } catch { this.clients.delete(c); }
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
