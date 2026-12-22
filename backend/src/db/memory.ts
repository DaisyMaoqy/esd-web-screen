import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';
import type { AlarmPage, AlarmQuery, Store } from './store.js';
import { DEFAULT_GLOBAL_CONFIG, defaultAcqConfig } from './store.js';
import type { AcqConfigDoc, AcqConfigInput, AlarmEvent, AppUser, CommandAudit, FanConfig, GlobalConfig } from '../shared/types.js';

interface MemoryData {
  /** 以下 4 项为历史兼容占位：工艺参数已改由第三方接口提供，服务层不再读写 */
  globalConfig: GlobalConfig;
  acqConfig: AcqConfigDoc;
  acqBackup: AcqConfigDoc | null;
  fanConfigs: Record<string, FanConfig>;
  audits: CommandAudit[];
  alarmEvents: AlarmEvent[];
  refreshTokens: Record<string, { userId: string; expiresAt: string }>;
  appUsers: Record<string, AppUser>;
}

const empty = (): MemoryData => ({
  globalConfig: structuredClone(DEFAULT_GLOBAL_CONFIG),
  acqConfig: defaultAcqConfig(), acqBackup: null,
  fanConfigs: {}, audits: [], alarmEvents: [], refreshTokens: {}, appUsers: {},
});

/** 本地开发 / 无第三方库时的降级仓储；数据落 Docker volume 内 JSON，原子写入 */
export class MemoryStore implements Store {
  private data: MemoryData = empty();
  private file = '';

  async init(): Promise<void> {
    let dir = env.DATA_DIR;
    try { await mkdir(dir, { recursive: true }); }
    catch { dir = join(tmpdir(), 'esd-screen-data'); await mkdir(dir, { recursive: true }); }
    this.file = join(dir, 'esd-store.json');
    try {
      this.data = { ...empty(), ...(JSON.parse(await readFile(this.file, 'utf8')) as MemoryData) };
    } catch { await this.flush(); }
    logger.info('store_ready', { driver: 'memory', file: this.file });
  }

  private async flush(): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    await rename(tmp, this.file);
  }

  async ping(): Promise<void> { /* 内存驱动恒可用 */ }
  async getGlobalConfig(): Promise<GlobalConfig> { return structuredClone(this.data.globalConfig); }
  async saveGlobalConfig(c: GlobalConfig): Promise<void> { this.data.globalConfig = c; await this.flush(); }

  async getAcqConfig(): Promise<AcqConfigDoc> { return structuredClone(this.data.acqConfig); }
  async saveAcqConfig(input: AcqConfigInput): Promise<AcqConfigDoc> {
    // 整份覆盖前留存上一版，供「恢复上一版」使用
    this.data.acqBackup = structuredClone(this.data.acqConfig);
    const doc: AcqConfigDoc = {
      links: structuredClone(input.links), areas: structuredClone(input.areas),
      version: this.data.acqConfig.version + 1, updatedAt: new Date().toISOString(),
    };
    this.data.acqConfig = doc;
    await this.flush();
    return structuredClone(doc);
  }
  async restoreAcqConfig(): Promise<AcqConfigDoc | null> {
    if (!this.data.acqBackup) return null;
    const restored = this.data.acqBackup;
    this.data.acqBackup = structuredClone(this.data.acqConfig);
    this.data.acqConfig = restored;
    await this.flush();
    return structuredClone(restored);
  }

  async listFanConfigs(): Promise<FanConfig[]> { return Object.values(this.data.fanConfigs).map(c => structuredClone(c)); }
  async getFanConfig(pointId: string): Promise<FanConfig | null> { return structuredClone(this.data.fanConfigs[pointId] ?? null); }
  async upsertFanConfig(c: FanConfig): Promise<FanConfig> {
    this.data.fanConfigs[c.pointId] = c; await this.flush(); return c;
  }

  async insertAudit(a: CommandAudit): Promise<void> {
    this.data.audits.unshift(a);
    this.data.audits = this.data.audits.slice(0, 500);
    await this.flush();
  }
  async listAudit(limit: number): Promise<CommandAudit[]> { return this.data.audits.slice(0, Math.min(limit, 100)); }

  async insertAlarmEvent(e: AlarmEvent): Promise<void> {
    this.data.alarmEvents.unshift(e);
    this.data.alarmEvents = this.data.alarmEvents.slice(0, 2000);
    await this.flush();
  }
  async closeAlarmEvents(pointId: string, endTime: string): Promise<void> {
    for (const e of this.data.alarmEvents) {
      if (e.pointId === pointId && e.status === 'active') { e.endTime = endTime; e.status = 'closed'; }
    }
    await this.flush();
  }
  async listAlarmEvents(q: AlarmQuery): Promise<AlarmPage> {
    // 先按「厂区 / 状态 / 时间窗」收敛出一批基础行，等级胶囊的条数就按这批算（忽略等级自身筛选）
    let base = this.data.alarmEvents;
    if (q.pointId) base = base.filter(e => e.pointId === q.pointId);
    if (q.area) base = base.filter(e => e.area === q.area);
    if (q.status) base = base.filter(e => e.status === q.status);
    if (q.fromTime) base = base.filter(e => e.startTime >= q.fromTime!);
    if (q.toTime) base = base.filter(e => e.startTime <= q.toTime!);
    const facets: AlarmPage['facets'] = { 1: 0, 2: 0, 3: 0 };
    for (const e of base) if (e.level === 1 || e.level === 2 || e.level === 3) facets[e.level]++;
    let rows = base;
    const levels = q.levels?.length ? q.levels : q.level !== undefined ? [q.level] : [];
    if (levels.length) rows = rows.filter(e => levels.includes(e.level));
    rows = [...rows].sort((a, b) => b.startTime.localeCompare(a.startTime));
    return { total: rows.length, facets, rows: rows.slice(q.offset, q.offset + q.limit) };
  }

  async saveRefreshToken(hash: string, expiresAt: string, userId: string): Promise<void> {
    this.data.refreshTokens[hash] = { userId, expiresAt }; await this.flush();
  }
  async takeRefreshToken(hash: string): Promise<string | null> {
    const t = this.data.refreshTokens[hash];
    if (!t || Date.parse(t.expiresAt) < Date.now()) { delete this.data.refreshTokens[hash]; await this.flush(); return null; }
    delete this.data.refreshTokens[hash]; await this.flush(); return t.userId;
  }
  async deleteRefreshToken(hash: string): Promise<void> {
    delete this.data.refreshTokens[hash]; await this.flush();
  }

  async getUserByUsername(username: string): Promise<AppUser | null> {
    const u = Object.values(this.data.appUsers).find(x => x.username === username);
    return u ? structuredClone(u) : null;
  }
  async getUserById(id: string): Promise<AppUser | null> { return structuredClone(this.data.appUsers[id] ?? null); }
  async listUsers(): Promise<AppUser[]> {
    return Object.values(this.data.appUsers).map(u => structuredClone(u))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async insertUser(u: AppUser): Promise<void> { this.data.appUsers[u.id] = u; await this.flush(); }
  async updateUser(u: AppUser): Promise<void> { this.data.appUsers[u.id] = u; await this.flush(); }
  async deleteUser(id: string): Promise<void> { delete this.data.appUsers[id]; await this.flush(); }

  async close(): Promise<void> { /* no-op */ }
}
