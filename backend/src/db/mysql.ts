import { createConnection, createPool, type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';
import type { AlarmPage, AlarmQuery, HistoryPage, HistorySample, Store } from './store.js';
import { DEFAULT_GLOBAL_CONFIG } from './store.js';
import type {
  AcqChannel, AcqConfigDoc, AcqConfigInput, AcqLink, AlarmEvent, AlarmLevel, AppUser, AreaOption,
  BuzzerConfig, CommandAudit, FanConfig, GlobalConfig, HistoryRow, LevelConfig,
} from '../shared/types.js';

/**
 * MySQL 8.0 驱动（第三方确认用 MySQL 存本系统自有元数据：用户 / 令牌 / 审计 / 告警 / 链路 / 风机配置）。
 *
 * 方言要点（与 postgres.ts 的差异）：
 * - 占位符 `?`（不是 `$n`）；`ON CONFLICT ... DO UPDATE` → `ON DUPLICATE KEY UPDATE`
 * - `DELETE ... RETURNING` 不支持 → 事务内 `SELECT ... FOR UPDATE` + `DELETE`
 * - 时间统一 `DATETIME(3)`：写入传 Date 对象、连接 timezone 固定 +00:00；
 *   SQL 里取「现在」一律用 `UTC_TIMESTAMP(3)`，不依赖服务器/会话时区
 * - `BOOLEAN` → `TINYINT(1)`，读回 1/0 转布尔；`JSON` 列由驱动解析成对象
 * - 迁移文件用 `*.mysql.sql`，且 MySQL 不支持 `CREATE INDEX IF NOT EXISTS`，索引在建表内联
 */

// 迁移 SQL 与源码一起交付；tsc 不复制 .sql，故运行时从两个候选路径读取
const MIGRATION_FILES = ['001_init.mysql.sql', '002_acq_links.mysql.sql', '003_users.mysql.sql', '004_history.mysql.sql'];
const MIGRATION_DIRS = [
  join(dirname(fileURLToPath(import.meta.url)), 'migrations'),
  join(process.cwd(), 'src/db/migrations'),
];

async function readMigrations(): Promise<string> {
  for (const dir of MIGRATION_DIRS) {
    try {
      const parts = await Promise.all(MIGRATION_FILES.map(f => readFile(join(dir, f), 'utf8')));
      return parts.join('\n');
    } catch { /* try next dir */ }
  }
  throw new Error(`找不到 MySQL 迁移文件：${MIGRATION_FILES.join(', ')}`);
}

interface DbParts {
  host: string; port: number; user: string; password: string; database: string;
}

/** 解析 mysql://user:pass@host:3306/db 连接串（库名允许为空，由 init 自动创建） */
function parseUrl(raw: string): DbParts {
  const u = new URL(raw);
  if (u.protocol !== 'mysql:') {
    throw new Error(`DATABASE_URL 必须以 mysql:// 开头（当前 ${u.protocol}//），驱动选 mysql 时不能填 postgres 串`);
  }
  return {
    host: u.hostname || '127.0.0.1',
    port: u.port ? Number(u.port) : 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

const sslOpt = (): { rejectUnauthorized: boolean } | undefined =>
  env.dbSsl ? { rejectUnauthorized: false } : undefined;

type Row = RowDataPacket & Record<string, unknown>;

const num = (v: unknown): number => Number(v);
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 't';
/** 自增/整型参数内联前先收敛成安全整数，避免 LIMIT ? 在某些 MySQL 版本上的类型报错 */
const int = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
};
/** 字符串/Date → Date（mysql2 按连接 timezone 转成 DATETIME(3) 字面量）；null 原样透传 */
const dt = (v: string | Date | null | undefined): Date | null =>
  v === null || v === undefined ? null : (v instanceof Date ? v : new Date(v));
const iso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
};
/** JSON 列：mysql2 已解析成对象；若驱动返回字符串则兜底解析 */
function obj<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') {
    try { return JSON.parse(v) as T; } catch { return fallback; }
  }
  return v as T;
}

export class MysqlStore implements Store {
  private readonly parts: DbParts;
  private readonly pool: Pool;

  constructor() {
    this.parts = parseUrl(env.DATABASE_URL ?? '');
    this.pool = createPool({
      ...this.parts,
      ssl: sslOpt(),
      waitForConnections: true,
      connectionLimit: 10,
      maxIdle: 10,
      idleTimeout: 30_000,
      connectTimeout: 5_000,
      charset: 'utf8mb4',
      // 读写 DATETIME 一律按 UTC，避免「服务器时区 +08:00」与「写入 UTC」混用导致偏移
      timezone: '+00:00',
      dateStrings: false,
      decimalNumbers: true,
      namedPlaceholders: false,
      multipleStatements: false,
    });
  }

  /** 单条查询（text 协议，`?` 占位符） */
  private async q<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    const [rows] = await this.pool.query(sql, params);
    return rows as unknown as T[];
  }

  /** 执行写语句，返回影响行数 */
  private async exec(sql: string, params: unknown[] = []): Promise<number> {
    const [r] = await this.pool.query(sql, params);
    return (r as { affectedRows?: number }).affectedRows ?? 0;
  }

  private async tx<T>(fn: (c: PoolConnection) => Promise<T>): Promise<T> {
    const c = await this.pool.getConnection();
    try {
      await c.beginTransaction();
      const out = await fn(c);
      await c.commit();
      return out;
    } catch (e) {
      try { await c.rollback(); } catch { /* ignore */ }
      throw e;
    } finally { c.release(); }
  }

  async init(): Promise<void> {
    try {
      await this.migrate();
    } catch (e) {
      // 空库首次部署：库还没建时按连接串里的库名自动创建（账号需具备 CREATE 权限）
      if ((e as { code?: string }).code === 'ER_BAD_DB_ERROR') {
        await this.createDatabase();
        await this.migrate();
      } else { throw e; }
    }
    logger.info('store_ready', { driver: 'mysql', db: this.parts.database, ssl: env.dbSsl, paramsSource: 'upstream' });
  }

  /** 用独立连接跑迁移（DDL 需要 multipleStatements，故不污染业务连接池） */
  private async migrate(): Promise<void> {
    const sql = await readMigrations();
    const conn = await createConnection({
      ...this.parts, ssl: sslOpt(), charset: 'utf8mb4', timezone: '+00:00',
      multipleStatements: true, connectTimeout: 5_000,
    });
    try { await conn.query(sql); } finally { await conn.end(); }
  }

  private async createDatabase(): Promise<void> {
    const name = this.parts.database;
    if (!/^[A-Za-z0-9_$]+$/.test(name)) {
      throw new Error(`库名不合法（只允许字母数字下划线）：${name}`);
    }
    const conn = await createConnection({
      host: this.parts.host, port: this.parts.port, user: this.parts.user,
      password: this.parts.password, ssl: sslOpt(), connectTimeout: 5_000,
    });
    try {
      await conn.query(
        `CREATE DATABASE IF NOT EXISTS \`${name}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
      );
      logger.info('store_db_created', { db: name });
    } finally { await conn.end(); }
  }

  async ping(): Promise<void> { await this.q('SELECT 1'); }

  async close(): Promise<void> { await this.pool.end(); }

  /* ---------------- 全局阈值 / 蜂鸣器 ---------------- */

  async getGlobalConfig(): Promise<GlobalConfig> {
    const [r] = await this.q('SELECT levels, buzzer FROM global_config WHERE id = 1');
    return {
      levels: obj<LevelConfig>(r?.levels, DEFAULT_GLOBAL_CONFIG.levels),
      buzzer: obj<BuzzerConfig>(r?.buzzer, DEFAULT_GLOBAL_CONFIG.buzzer),
    };
  }

  async saveGlobalConfig(c: GlobalConfig): Promise<void> {
    await this.exec(
      `INSERT INTO global_config (id, levels, buzzer, updated_at)
       VALUES (1, ?, ?, UTC_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE levels=VALUES(levels), buzzer=VALUES(buzzer), updated_at=UTC_TIMESTAMP(3)`,
      [JSON.stringify(c.levels), JSON.stringify(c.buzzer)],
    );
  }

  /* ---------------- 采集链路配置 ---------------- */

  private toLink(r: Row): AcqLink {
    return {
      linkId: String(r.link_id), host: String(r.host), port: num(r.port),
      interval: num(r.interval_ms), timeout: num(r.timeout_ms), retries: num(r.retries),
      protocol: String(r.protocol) as AcqLink['protocol'], mock: bool(r.mock), enabled: bool(r.enabled),
      slaves: obj<AcqChannel[]>(r.slaves, []),
    };
  }

  /** 只做 DELETE + INSERT，事务由调用方持有 */
  private async writeLinksOn(c: PoolConnection, links: AcqLink[], areas: AreaOption[]): Promise<void> {
    await c.query('DELETE FROM acq_link');
    await c.query('DELETE FROM area_option');
    for (const [i, l] of links.entries()) {
      await c.query(
        `INSERT INTO acq_link
          (link_id,host,port,interval_ms,timeout_ms,retries,protocol,mock,enabled,slaves,sort_order)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [l.linkId, l.host, l.port, l.interval, l.timeout, l.retries, l.protocol,
          l.mock ? 1 : 0, l.enabled ? 1 : 0, JSON.stringify(l.slaves), i],
      );
    }
    for (const [i, a] of areas.entries()) {
      await c.query('INSERT INTO area_option (prefix,name,sort_order) VALUES (?,?,?)', [a.prefix, a.name, i]);
    }
  }

  async getAcqConfig(): Promise<AcqConfigDoc> {
    const [links, areas, meta] = await Promise.all([
      this.q('SELECT * FROM acq_link ORDER BY sort_order, link_id'),
      this.q('SELECT * FROM area_option ORDER BY sort_order, prefix'),
      this.q('SELECT version, updated_at FROM acq_meta WHERE id=1'),
    ]);
    return {
      links: links.map(r => this.toLink(r)),
      areas: areas.map(r => ({ prefix: String(r.prefix), name: String(r.name) })),
      version: num(meta[0]?.version ?? 0),
      updatedAt: iso(meta[0]?.updated_at) ?? new Date().toISOString(),
    };
  }

  async saveAcqConfig(input: AcqConfigInput): Promise<AcqConfigDoc> {
    await this.tx(async c => {
      const [lr] = await c.query('SELECT * FROM acq_link ORDER BY sort_order, link_id');
      const [ar] = await c.query('SELECT * FROM area_option ORDER BY sort_order, prefix');
      const [mr] = await c.query('SELECT version, updated_at FROM acq_meta WHERE id=1');
      const lrRows = lr as Row[];
      const mrRows = mr as Row[];
      const backup = {
        links: lrRows.map(r => this.toLink(r)),
        areas: (ar as Row[]).map(r => ({ prefix: String(r.prefix), name: String(r.name) })),
        version: num(mrRows[0]?.version ?? 0),
        updatedAt: iso(mrRows[0]?.updated_at) ?? new Date().toISOString(),
      };
      await c.query(
        `INSERT INTO acq_backup (id, doc, saved_at) VALUES (1, ?, UTC_TIMESTAMP(3))
         ON DUPLICATE KEY UPDATE doc=VALUES(doc), saved_at=UTC_TIMESTAMP(3)`,
        [JSON.stringify(backup)],
      );
      await this.writeLinksOn(c, input.links, input.areas);
      await c.query('UPDATE acq_meta SET version=version+1, updated_at=UTC_TIMESTAMP(3) WHERE id=1');
    });
    return this.getAcqConfig();
  }

  async restoreAcqConfig(): Promise<AcqConfigDoc | null> {
    const [r] = await this.q('SELECT doc FROM acq_backup WHERE id=1');
    if (!r) return null;
    const doc = obj<AcqConfigDoc | null>(r.doc, null);
    if (!doc || !Array.isArray(doc.links)) return null;
    const current = await this.getAcqConfig();
    await this.tx(async c => {
      await c.query('UPDATE acq_backup SET doc=?, saved_at=UTC_TIMESTAMP(3) WHERE id=1', [JSON.stringify(current)]);
      await this.writeLinksOn(c, doc.links, doc.areas ?? []);
      await c.query('UPDATE acq_meta SET version=?, updated_at=UTC_TIMESTAMP(3) WHERE id=1', [int(doc.version)]);
    });
    return this.getAcqConfig();
  }

  /* ---------------- 风机配置 ---------------- */

  private toFanConfig(r: Row): FanConfig {
    return {
      pointId: String(r.point_id), enabled: bool(r.enabled), autoMode: bool(r.auto_mode),
      startThresholdV: num(r.start_threshold_v), stopThresholdV: num(r.stop_threshold_v),
      relay: obj<FanConfig['relay']>(r.relay, {} as FanConfig['relay']),
      updatedAt: iso(r.updated_at) ?? new Date().toISOString(),
    };
  }

  async listFanConfigs(): Promise<FanConfig[]> {
    return (await this.q('SELECT * FROM fan_config ORDER BY point_id')).map(r => this.toFanConfig(r));
  }

  async getFanConfig(pointId: string): Promise<FanConfig | null> {
    const [r] = await this.q('SELECT * FROM fan_config WHERE point_id=?', [pointId]);
    return r ? this.toFanConfig(r) : null;
  }

  async upsertFanConfig(c: FanConfig): Promise<FanConfig> {
    await this.exec(
      `INSERT INTO fan_config
        (point_id,enabled,auto_mode,start_threshold_v,stop_threshold_v,relay,updated_at)
       VALUES (?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE enabled=VALUES(enabled), auto_mode=VALUES(auto_mode),
         start_threshold_v=VALUES(start_threshold_v), stop_threshold_v=VALUES(stop_threshold_v),
         relay=VALUES(relay), updated_at=VALUES(updated_at)`,
      [c.pointId, c.enabled ? 1 : 0, c.autoMode ? 1 : 0, c.startThresholdV, c.stopThresholdV,
        JSON.stringify(c.relay), dt(c.updatedAt)],
    );
    return (await this.getFanConfig(c.pointId))!;
  }

  /* ---------------- 控制审计 ---------------- */

  async insertAudit(a: CommandAudit): Promise<void> {
    await this.exec(
      `INSERT INTO command_audit (id,point_id,command,source,operator,result,message,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [a.id, a.pointId, a.command, a.source, a.operator, a.result, a.message, dt(a.createdAt)],
    );
  }

  async listAudit(limit: number): Promise<CommandAudit[]> {
    return (await this.q(`SELECT * FROM command_audit ORDER BY created_at DESC LIMIT ${int(limit, 100)}`))
      .map(r => ({
        id: String(r.id), pointId: String(r.point_id), command: String(r.command) as CommandAudit['command'],
        source: String(r.source) as CommandAudit['source'], operator: String(r.operator),
        result: String(r.result) as CommandAudit['result'], message: String(r.message),
        createdAt: iso(r.created_at) ?? new Date().toISOString(),
      }));
  }

  /* ---------------- 告警记录 ---------------- */

  async insertAlarmEvent(e: AlarmEvent): Promise<void> {
    await this.exec(
      `INSERT INTO alarm_event (id,point_id,area,level,peak_v,start_time,end_time,status)
       VALUES (?,?,?,?,?,?,?,?)`,
      [e.id, e.pointId, e.area, e.level, e.peakV, dt(e.startTime), dt(e.endTime), e.status],
    );
  }

  async closeAlarmEvents(pointId: string, endTime: string): Promise<void> {
    await this.exec(
      "UPDATE alarm_event SET end_time=?, status='closed' WHERE point_id=? AND status='active'",
      [dt(endTime), pointId],
    );
  }

  async listAlarmEvents(q: AlarmQuery): Promise<AlarmPage> {
    // 基础条件（厂区 / 状态 / 时间窗）：等级胶囊的条数按这批算，忽略等级自身筛选
    const base: string[] = [];
    const bp: unknown[] = [];
    if (q.pointId) { bp.push(q.pointId); base.push('point_id=?'); }
    if (q.area) { bp.push(q.area); base.push('area=?'); }
    if (q.status) { bp.push(q.status); base.push('status=?'); }
    if (q.fromTime) { bp.push(dt(q.fromTime)); base.push('start_time>=?'); }
    if (q.toTime) { bp.push(dt(q.toTime)); base.push('start_time<=?'); }
    const bw = base.length ? `WHERE ${base.join(' AND ')}` : '';
    const facets: AlarmPage['facets'] = { 1: 0, 2: 0, 3: 0 };
    const fRows = await this.q<Row>(`SELECT level, CAST(COUNT(*) AS SIGNED) AS n FROM alarm_event ${bw} GROUP BY level`, bp);
    for (const r of fRows) {
      const lv = num(r.level);
      if (lv === 1 || lv === 2 || lv === 3) facets[lv] = num(r.n);
    }
    // 等级多选作为附加条件
    const where = [...base];
    const p = [...bp];
    const levels = q.levels?.length ? q.levels : q.level !== undefined ? [q.level] : [];
    if (levels.length) { where.push(`level IN (${levels.map(() => '?').join(',')})`); p.push(...levels); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [c] = await this.q<Row>(`SELECT CAST(COUNT(*) AS SIGNED) AS n FROM alarm_event ${w}`, p);
    const rows = await this.q(
      `SELECT * FROM alarm_event ${w} ORDER BY start_time DESC LIMIT ${int(q.limit, 50)} OFFSET ${int(q.offset)}`,
      p,
    );
    return {
      total: num(c?.n ?? 0),
      facets,
      rows: rows.map(r => ({
        id: String(r.id), pointId: String(r.point_id), area: String(r.area),
        level: num(r.level) as AlarmEvent['level'], peakV: num(r.peak_v),
        startTime: iso(r.start_time) ?? new Date().toISOString(),
        endTime: iso(r.end_time),
        status: String(r.status) as AlarmEvent['status'],
      })),
    };
  }

  /* ---------------- 历史采样 ---------------- */

  async appendHistory(rows: HistorySample[]): Promise<void> {
    if (!rows.length) return;
    // 一条多行 INSERT：每帧最多十来个点位，批量写比逐条快得多
    const values = rows.map(() => '(?,?,?,?,?,?)').join(',');
    const params: unknown[] = [];
    for (const r of rows) {
      params.push(r.pointId, dt(r.t), r.v, r.level, r.temperature, r.humidity);
    }
    await this.exec(`INSERT INTO sensor_history (point_id,ts,v,level,temperature,humidity) VALUES ${values}`, params);
  }

  private toHistoryRow(r: Row): HistoryRow {
    return {
      t: iso(r.ts) ?? new Date().toISOString(),
      v: num(r.v),
      level: num(r.level) as AlarmLevel,
      temperature: r.temperature == null ? null : num(r.temperature),
      humidity: r.humidity == null ? null : num(r.humidity),
    };
  }

  async queryHistory(pointId: string, from: string, to: string, limit: number): Promise<HistoryPage> {
    const where = 'WHERE point_id=? AND ts>=? AND ts<=?';
    const p = [pointId, dt(from), dt(to)];
    const [c] = await this.q<Row>(`SELECT CAST(COUNT(*) AS SIGNED) AS n FROM sensor_history ${where}`, p);
    const total = num(c?.n ?? 0);
    // 超上限时取最近的一段（与页面「共 N 条」+ 截断提示口径一致）
    const take = Math.max(1, int(limit, 1000));
    const rows = await this.q<Row>(
      `SELECT ts,v,level,temperature,humidity FROM sensor_history ${where} ORDER BY ts DESC LIMIT ${take}`,
      p,
    );
    return { total, rows: rows.map(r => this.toHistoryRow(r)).reverse() };
  }

  async pruneHistory(before: string): Promise<number> {
    const [r] = await this.q<Row>(
      'SELECT CAST(COUNT(*) AS SIGNED) AS n FROM sensor_history WHERE ts<?', [dt(before)],
    );
    const n = num(r?.n ?? 0);
    if (n > 0) await this.exec('DELETE FROM sensor_history WHERE ts<?', [dt(before)]);
    return n;
  }

  /* ---------------- 刷新令牌 ---------------- */

  async saveRefreshToken(hash: string, expiresAt: string, userId: string): Promise<void> {
    await this.exec(
      `INSERT INTO refresh_token (token_hash,user_id,expires_at) VALUES (?,?,?)
       ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), expires_at=VALUES(expires_at)`,
      [hash, userId, dt(expiresAt)],
    );
  }

  /** 原子消费：事务内 SELECT ... FOR UPDATE 再 DELETE（MySQL 无 DELETE ... RETURNING） */
  async takeRefreshToken(hash: string): Promise<string | null> {
    return this.tx(async c => {
      const [rows] = await c.query(
        'SELECT user_id FROM refresh_token WHERE token_hash=? AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE',
        [hash],
      );
      const row = (rows as Row[])[0];
      if (!row) {
        // 过期或不存在：顺手清理过期行，避免表无限增长
        await c.query('DELETE FROM refresh_token WHERE token_hash=?', [hash]);
        return null;
      }
      await c.query('DELETE FROM refresh_token WHERE token_hash=?', [hash]);
      return String(row.user_id);
    });
  }

  async deleteRefreshToken(hash: string): Promise<void> {
    await this.exec('DELETE FROM refresh_token WHERE token_hash=?', [hash]);
  }

  /* ---------------- 用户与权限 ---------------- */

  private toUser(r: Row): AppUser {
    return {
      id: String(r.id), username: String(r.username), passwordHash: String(r.password_hash),
      role: String(r.role) as AppUser['role'], enabled: bool(r.enabled), ver: num(r.ver),
      createdAt: iso(r.created_at) ?? new Date().toISOString(),
      lastLoginAt: iso(r.last_login_at),
    };
  }

  async getUserByUsername(username: string): Promise<AppUser | null> {
    const [r] = await this.q('SELECT * FROM app_user WHERE username=?', [username]);
    return r ? this.toUser(r) : null;
  }

  async getUserById(id: string): Promise<AppUser | null> {
    const [r] = await this.q('SELECT * FROM app_user WHERE id=?', [id]);
    return r ? this.toUser(r) : null;
  }

  async listUsers(): Promise<AppUser[]> {
    return (await this.q('SELECT * FROM app_user ORDER BY created_at, username')).map(r => this.toUser(r));
  }

  async insertUser(u: AppUser): Promise<void> {
    await this.exec(
      `INSERT INTO app_user (id,username,password_hash,role,enabled,ver,created_at,last_login_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [u.id, u.username, u.passwordHash, u.role, u.enabled ? 1 : 0, u.ver,
        dt(u.createdAt), dt(u.lastLoginAt)],
    );
  }

  async updateUser(u: AppUser): Promise<void> {
    await this.exec(
      'UPDATE app_user SET username=?,password_hash=?,role=?,enabled=?,ver=?,last_login_at=? WHERE id=?',
      [u.username, u.passwordHash, u.role, u.enabled ? 1 : 0, u.ver, dt(u.lastLoginAt), u.id],
    );
  }

  async deleteUser(id: string): Promise<void> { await this.exec('DELETE FROM app_user WHERE id=?', [id]); }
}