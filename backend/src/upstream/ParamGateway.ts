import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { env } from '../config/env.js';
import { defaultUpstreamParams } from '../db/store.js';
import { conflict, forbidden, upstreamError } from '../errors/AppError.js';
import { logger } from '../shared/logger.js';
import type { ParamSource, ParamState, UpstreamParams } from '../shared/types.js';
import type { UpstreamClient } from './UpstreamClient.js';

/**
 * 工艺参数读透网关：全局阈值 / 风机阈值与继电器 / 采集链路与点位的唯一入口。
 * - 权威源恒为第三方接口（fetchParams/saveParams），本地库不存这些参数；
 * - 短 TTL 缓存避免每轮轮询打第三方；接口异常时回退最近一次成功值并标记 stale；
 * - 写操作先拉最新、再整份写回，且 stale 时拒绝写入，杜绝用陈旧值覆盖第三方配置。
 */
export class ParamGateway {
  private cache: UpstreamParams | null = null;
  /** 上一版参数，供「恢复上一版」写回；落盘到 DATA_DIR，重启后仍可恢复（原先只在进程内存里） */
  private previous: UpstreamParams | null = null;
  private readonly previousFile = isAbsolute(env.PARAMS_PREVIOUS_FILE)
    ? env.PARAMS_PREVIOUS_FILE
    : join(env.DATA_DIR, env.PARAMS_PREVIOUS_FILE);
  private source: ParamSource = 'seed';
  private fetchedAt = 0;
  private stale = false;
  private inflight: Promise<UpstreamParams> | null = null;

  constructor(private readonly upstream: UpstreamClient) {
    this.loadPrevious();
  }

  /** 启动时读回上一版快照；文件缺失/损坏只告警，不影响启动 */
  private loadPrevious(): void {
    try {
      if (!existsSync(this.previousFile)) return;
      const p = JSON.parse(readFileSync(this.previousFile, 'utf8')) as UpstreamParams;
      if (p && Array.isArray(p.links) && p.global) this.previous = p;
      logger.info('params_previous_loaded', { file: this.previousFile, version: this.previous?.version });
    } catch (err) {
      logger.warn('params_previous_load_failed', { message: err instanceof Error ? err.message : String(err) });
    }
  }

  private persistPrevious(p: UpstreamParams | null): void {
    try {
      if (!p) return;
      mkdirSync(dirname(this.previousFile), { recursive: true });
      const tmp = `${this.previousFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(p, null, 2), 'utf8');
      renameSync(tmp, this.previousFile);
    } catch (err) {
      logger.warn('params_previous_persist_failed', { message: err instanceof Error ? err.message : String(err) });
    }
  }

  /** force=true 跳过 TTL（写前、保存后即时生效时用） */
  async get(force = false): Promise<UpstreamParams> {
    if (!force && this.cache && Date.now() - this.fetchedAt < env.UPSTREAM_PARAMS_TTL_MS) {
      return structuredClone(this.cache);
    }
    if (this.inflight) return structuredClone(await this.inflight);
    this.inflight = this.fetch();
    try { return structuredClone(await this.inflight); }
    finally { this.inflight = null; }
  }

  private async fetch(): Promise<UpstreamParams> {
    try {
      const p = await this.upstream.fetchParams();
      this.cache = p; this.source = 'upstream'; this.stale = false; this.fetchedAt = Date.now();
      return p;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.fetchedAt = Date.now();
      this.stale = true;
      if (this.cache) {
        logger.warn('params_upstream_fallback', { message: msg, version: this.cache.version });
        return this.cache;
      }
      this.cache = defaultUpstreamParams();
      this.source = 'seed';
      logger.error('params_seed_fallback', { message: msg, hint: '第三方参数接口不可用，暂用默认种子，禁止写入' });
      return this.cache;
    }
  }

  /** 配置弹窗显示「参数来源」，现场排障用 */
  state(): ParamState {
    return {
      source: this.source,
      fetchedAt: new Date(this.fetchedAt || Date.now()).toISOString(),
      stale: this.stale,
      writable: env.paramsWritable,
      upstreamName: this.upstream.name,
      version: this.cache?.version ?? 0,
      updatedAt: this.cache?.updatedAt ?? '',
    };
  }

  /** 管理员编辑：mutator 基于最新参数产出新文档，网关负责版本号与写回 */
  async write(mutator: (current: UpstreamParams) => UpstreamParams | Promise<UpstreamParams>): Promise<UpstreamParams> {
    if (!env.paramsWritable) {
      throw forbidden('第三方参数接口为只读（UPSTREAM_PARAMS_WRITE=readonly），当前不允许编辑配置');
    }
    const current = await this.get(true);
    if (this.stale) {
      throw upstreamError('第三方参数接口不可用，已阻止基于缓存的写入，避免覆盖第三方配置');
    }
    const next = await mutator(structuredClone(current));
    next.version = current.version + 1;
    next.updatedAt = new Date().toISOString();
    const result = await this.upstream.saveParams(next);
    if (!result.accepted) throw upstreamError(`第三方拒绝保存参数：${result.message}`);
    this.previous = current;
    this.persistPrevious(this.previous);
    this.cache = next; this.source = 'upstream'; this.stale = false; this.fetchedAt = Date.now();
    logger.info('params_saved_to_upstream', {
      version: next.version, links: next.links.length, fans: next.fans.length,
      channels: next.links.reduce((n, l) => n + l.slaves.length, 0),
    });
    return structuredClone(next);
  }

  /** 「恢复上一版」：把上一版参数整份写回第三方，并与当前版本互换以便再次恢复 */
  async restore(): Promise<UpstreamParams> {
    if (!env.paramsWritable) {
      throw forbidden('第三方参数接口为只读（UPSTREAM_PARAMS_WRITE=readonly），无法恢复配置');
    }
    if (!this.previous) throw conflict('暂无可恢复的上一版配置（保存过一次后才会记录上一版）');
    const current = await this.get(true);
    if (this.stale) throw upstreamError('第三方参数接口不可用，已阻止基于缓存的恢复操作');
    const next: UpstreamParams = {
      ...structuredClone(this.previous),
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
    };
    const result = await this.upstream.saveParams(next);
    if (!result.accepted) throw upstreamError(`第三方拒绝恢复参数：${result.message}`);
    this.previous = current;
    this.persistPrevious(this.previous);
    this.cache = next; this.source = 'upstream'; this.stale = false; this.fetchedAt = Date.now();
    logger.info('params_restored_to_upstream', { version: next.version });
    return structuredClone(next);
  }
}
