import { appendFile, mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';

/**
 * MQTT 原始报文日志（溯源用）：把收发到的**原始字节**按 JSONL 逐条落盘，
 * 而不是只记「解析后的事件」——排查现场问题时经常需要看第三方到底发了什么字段、
 * 字段顺序、有没有多包/粘包、时间戳是秒还是毫秒。
 *
 * 设计取舍：
 * - 追加写 + 批量化（默认 300ms 或 32 条刷一次），避免 2Hz×N 路把 IO 打满；
 * - 按大小轮转（默认 20MB × 保留 5 份），磁盘有上限，不会把机器写满；
 * - 单条 payload 超过上限就截断并标记 fullBytes / truncated，防止个别大包撑爆文件；
 * - 队列积压超限时丢弃并计数（只告警不阻塞采集），保证任何情况下都不拖慢数据链路；
 * - 默认 auto：开发环境开、生产环境关，避免正式部署无人清理还持续写盘。
 */
export type RawLogDir = 'in' | 'out' | 'sys';

export interface RawLogExtra {
  qos?: number;
  retain?: boolean;
  msgType?: string;
  bytes?: number;
}

const MAX_PENDING = 5000;

export class MqttRawLog {
  private readonly filePath: string;
  private pending: string[] = [];
  private pendingBytes = 0;
  private writtenBytes = 0;
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing = false;
  private disabledReason: string | null = null;
  private dropped = 0;
  private ready = false;

  constructor() {
    const name = env.MQTT_RAW_LOG_FILE;
    this.filePath = isAbsolute(name) ? name : join(env.DATA_DIR, name);
  }

  /** auto = 非 production 才开 */
  private get active(): boolean {
    if (this.disabledReason) return false;
    if (env.MQTT_RAW_LOG === 'off') return false;
    if (env.MQTT_RAW_LOG === 'on') return true;
    return env.NODE_ENV !== 'production';
  }

  get enabled(): boolean { return this.active; }
  get path(): string { return this.filePath; }
  get stats(): { enabled: boolean; path: string; writtenBytes: number; dropped: number; disabledReason: string | null } {
    return { enabled: this.active, path: this.filePath, writtenBytes: this.writtenBytes, dropped: this.dropped, disabledReason: this.disabledReason };
  }

  /** 启动时把已有文件大小算进来，接着往下写（不覆盖历史） */
  async init(): Promise<void> {
    if (!this.active) return;
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      const st = await stat(this.filePath).catch(() => null);
      this.writtenBytes = st?.size ?? 0;
      this.ready = true;
      logger.info('mqtt_raw_log_ready', { file: this.filePath, maxBytes: env.MQTT_RAW_LOG_MAX_BYTES, keep: env.MQTT_RAW_LOG_KEEP });
    } catch (err) {
      this.disable(`初始化失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** 记录一条报文。payload 传原始 Buffer 或已序列化的字符串 */
  record(dir: RawLogDir, topic: string, payload: Buffer | string, extra: RawLogExtra = {}): void {
    if (!this.active) return;
    const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
    const limit = env.MQTT_RAW_LOG_MAX_PAYLOAD;
    const cut = buf.length > limit ? buf.subarray(0, limit) : buf;
    const text = cut.toString('utf8');
    // 二进制报文（含非法 UTF-8 替换符）改用 base64，避免落盘后无法还原
    const binary = text.includes('\uFFFD');
    const line = {
      ts: new Date().toISOString(),
      dir,
      topic,
      qos: extra.qos,
      retain: extra.retain ?? false,
      msgType: extra.msgType,
      bytes: buf.length,
      ...(buf.length > limit ? { truncated: true } : {}),
      payload: binary ? cut.toString('base64') : text,
      ...(binary ? { encoding: 'base64' } : {}),
    };
    this.enqueue(`${JSON.stringify(line)}\n`);
  }

  /** 连接/断开/订阅/异常等事件，和时间线排在一起便于对时 */
  event(name: string, detail: Record<string, unknown> = {}): void {
    if (!this.active) return;
    this.enqueue(`${JSON.stringify({ ts: new Date().toISOString(), dir: 'sys', event: name, ...detail })}\n`);
  }

  /** 刷盘（进程退出前调用）：等正在进行的刷盘跑完，再把剩余队列一次性写掉 */
  async close(): Promise<void> {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    for (let i = 0; i < 200 && this.flushing; i += 1) {
      await new Promise<void>(resolve => { setTimeout(resolve, 10); });
    }
    await this.flush();
  }

  private enqueue(line: string): void {
    if (this.pending.length >= MAX_PENDING) {
      this.dropped += 1;
      if (this.dropped === 1 || this.dropped % 500 === 0) {
        logger.warn('mqtt_raw_log_dropped', { dropped: this.dropped, hint: '写盘跟不上，已丢弃部分报文，检查磁盘或调大 MQTT_RAW_LOG_MAX_BYTES' });
      }
      return;
    }
    this.pending.push(line);
    this.pendingBytes += Buffer.byteLength(line);
    if (this.pendingBytes >= 64 * 1024) { void this.flush(); return; }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => { this.flushTimer = null; void this.flush(); }, 300);
      this.flushTimer.unref?.();
    }
  }

  /**
   * 刷盘：进入后把当前队列一直排空（期间新进来的数据归到下一轮），
   * 保证 close() 时等待方一定能等到队列写干净，不会出现「正在写就提前返回、尾部数据丢失」。
   */
  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      if (!this.ready) await this.init();
      while (this.pending.length > 0) {
        const batch = this.pending.join('');
        this.pending = [];
        this.pendingBytes = 0;
        if (this.writtenBytes + Buffer.byteLength(batch) > env.MQTT_RAW_LOG_MAX_BYTES) await this.rotate();
        await appendFile(this.filePath, batch, 'utf8');
        this.writtenBytes += Buffer.byteLength(batch);
      }
    } catch (err) {
      this.disable(`写盘失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.flushing = false;
    }
    // 排空过程中若又积压（本轮没轮到），再排一次
    if (this.pending.length > 0 && !this.flushTimer) {
      this.flushTimer = setTimeout(() => { this.flushTimer = null; void this.flush(); }, 50);
      this.flushTimer.unref?.();
    }
  }

  /** 按大小轮转：mqtt-raw.log → .1 → .2 …，保留 keep 份 */
  private async rotate(): Promise<void> {
    const keep = env.MQTT_RAW_LOG_KEEP;
    try {
      await unlink(`${this.filePath}.${keep}`).catch(() => undefined);
      for (let i = keep - 1; i >= 1; i -= 1) {
        await rename(`${this.filePath}.${i}`, `${this.filePath}.${i + 1}`).catch(() => undefined);
      }
      await rename(this.filePath, `${this.filePath}.1`).catch(() => undefined);
      this.writtenBytes = 0;
      logger.info('mqtt_raw_log_rotated', { file: this.filePath, keep });
    } catch (err) {
      logger.warn('mqtt_raw_log_rotate_failed', { message: err instanceof Error ? err.message : String(err) });
    }
  }

  private disable(reason: string): void {
    if (this.disabledReason) return;
    this.disabledReason = reason;
    this.pending = [];
    this.pendingBytes = 0;
    logger.warn('mqtt_raw_log_disabled', { reason, file: this.filePath });
  }

  /**
   * 读最近 N 行（给管理端「查看原始报文」用）：只从文件尾部读最后 256KB，
   * 不整文件加载，几千万行的日志也不会把内存打爆。
   */
  async tail(lines: number): Promise<{ file: string; lines: string[]; truncatedHead: boolean }> {
    const want = Math.max(1, Math.min(2000, lines));
    const st = await stat(this.filePath).catch(() => null);
    if (!st) return { file: this.filePath, lines: [], truncatedHead: false };
    const window = Math.min(st.size, 256 * 1024);
    const fh = await open(this.filePath, 'r');
    try {
      const buf = Buffer.alloc(window);
      await fh.read(buf, 0, window, st.size - window);
      const text = buf.toString('utf8');
      const all = text.split('\n').filter(Boolean);
      // 从文件中间开始读时，第一行大概率被截断，丢掉
      const complete = st.size > window ? all.slice(1) : all;
      return { file: this.filePath, lines: complete.slice(-want), truncatedHead: st.size > window };
    } finally {
      await fh.close();
    }
  }
}

export const mqttRawLog = new MqttRawLog();
