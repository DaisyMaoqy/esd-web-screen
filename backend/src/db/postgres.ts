import { Pool, type PoolClient } from 'pg';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';
import type { AlarmPage, AlarmQuery, HistoryPage, HistorySample, Store } from './store.js';
import type {
  AcqChannel, AcqConfigDoc, AcqConfigInput, AcqLink, AlarmEvent, AlarmLevel, AppUser, AreaOption,
  BuzzerConfig, CommandAudit, FanConfig, GlobalConfig, HistoryRow, LevelConfig,
} from '../shared/types.js';

// 迁移 SQL 与源码一起交付；tsc 不复制 .sql，故运行时从两个候选路径读取
const MIGRATION_FILES = ['001_init.postgres.sql', '002_acq_links.postgres.sql', '003_users.postgres.sql', '004_history.postgres.sql'];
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
  throw new Error(`找不到迁移文件：${MIGRATION_FILES.join(', ')}`);
}

type Row = Record<string, unknown>;
const num = (v: unknown): number => Number(v);
const bool = (v: unknown): boolean => v === true || v === 't' || v === 1;

export class PostgresStore implements Store {
  private readonly pool: Pool;

  constructor() {
    this.pool = new Pool({
      connectionString: env.DATABASE_URL,
      ssl: env.dbSsl ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }

  private async q<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    const r = await this.pool.query(sql, params);
    return r.rows as T[];
  }

  async init(): Promise<void> {
    await this.pool.query(await readMigrations());
    // 001/002 的参数表只作历史兼容占位，不再写入任何工艺参数：
    // 全局阈值/风机阈值/链路点位的权威源统一是第三方参数接口（见 upstream/ParamGateway.ts）。
    logger.info('store_ready', { driver: 'postgres', ssl: env.dbSsl, paramsSource: 'upstream' });
  }

  /** 事务内覆盖链路/厂区（多步写入，失败整体回滚） */
  private async writeLinks(links: AcqLink[], areas: AreaOption[]): Promise<void> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await this.writeLinksOn(c, links, areas);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; }
    finally { c.release(); }
  }

  /** 只做 DELETE + INSERT，事务由调用方持有 */
  private async writeLinksOn(c: PoolClient, links: AcqLink[], areas: AreaOption[]): Promise<void> {
    await c.query('DELETE FROM acq_link');
    await c.query('DELETE FROM area_option');
    for (const [i, l] of links.entries()) {
      await c.query(`INSERT INTO acq_link
        (link_id,host,port,interval_ms,timeout_ms,retries,protocol,mock,enabled,slaves,sort_order)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [l.linkId, l.host, l.port, l.interval, l.timeout, l.retries, l.protocol,
          l.mock, l.enabled, JSON.stringify(l.slaves), i]);
    }
    for (const [i, a] of areas.entries()) {
      await c.query('INSERT INTO area_option (prefix,name,sort_order) VALUES ($1,$2,$3)', [a.prefix, a.name, i]);
    }
  }

  private toLink(r: Row): AcqLink {
    return {
      linkId: String(r.link_id), host: String(r.host), port: num(r.port),
      interval: num(r.interval_ms), timeout: num(r.timeout_ms), retries: num(r.retries),
      protocol: String(r.protocol) as AcqLink['protocol'], mock: bool(r.mock), enabled: bool(r.enabled),
      slaves: (r.slaves ?? []) as AcqChannel[],
    };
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
      updatedAt: meta[0] ? new Date(String(meta[0].updated_at)).toISOString() : new Date().toISOString(),
    };
  }

  async saveAcqConfig(input: AcqConfigInput): Promise<AcqConfigDoc> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const [lr, ar, mr] = await Promise.all([
        c.query('SELECT * FROM acq_link ORDER BY sort_order, link_id'),
        c.query('SELECT * FROM area_option ORDER BY sort_order, prefix'),
        c.query('SELECT version, updated_at FROM acq_meta WHERE id=1'),
      ]);
      const backup = {
        links: lr.rows.map(r => this.toLink(r as Row)),
        areas: ar.rows.map(r => ({ prefix: String(r.prefix), name: String(r.name) })),
        version: num(mr.rows[0]?.version ?? 0),
        updatedAt: mr.rows[0] ? new Date(String(mr.rows[0].updated_at)).toISOString() : new Date().toISOString(),
      };
      await c.query(`INSERT INTO acq_backup (id,doc,saved_at) VALUES (1,$1,now())
        ON CONFLICT (id) DO UPDATE SET doc=EXCLUDED.doc, saved_at=now()`, [JSON.stringify(backup)]);
      await this.writeLinksOn(c, input.links, input.areas);
      await c.query('UPDATE acq_meta SET version=version+1, updated_at=now() WHERE id=1');
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; }
    finally { c.release(); }
    return this.getAcqConfig();
  }

  async restoreAcqConfig(): Promise<AcqConfigDoc | null> {
    const [r] = await this.q('SELECT doc FROM acq_backup WHERE id=1');
    if (!r) return null;
    const doc = r.doc as AcqConfigDoc;
    const current = await this.getAcqConfig();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE acq_backup SET doc=$1, saved_at=now() WHERE id=1', [JSON.stringify(current)]);
      await this.writeLinksOn(c, doc.links, doc.areas);
      await c.query('UPDATE acq_meta SET version=$1, updated_at=now() WHERE id=1', [doc.version]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; }
    finally { c.release(); }
    return this.getAcqConfig();
  }

  async ping(): Promise<void> { await this.q('SELECT 1'); }

  async getGlobalConfig(): Promise<GlobalConfig> {
    const [r] = await this.q('SELECT levels, buzzer FROM global_config WHERE id = 1');
    return { levels: r.levels as LevelConfig, buzzer: r.buzzer as BuzzerConfig };
  }

  async saveGlobalConfig(c: GlobalConfig): Promise<void> {
    await this.q('UPDATE global_config SET levels=$1, buzzer=$2, updated_at=now() WHERE id=1',
      [JSON.stringify(c.levels), JSON.stringify(c.buzzer)]);
  }

  private toFanConfig(r: Row): FanConfig {
    return {
      pointId: String(r.point_id), enabled: bool(r.enabled), autoMode: bool(r.auto_mode),
      startThresholdV: num(r.start_threshold_v), stopThresholdV: num(r.stop_threshold_v),
      relay: r.relay as FanConfig['relay'], updatedAt: new Date(String(r.updated_at)).toISOString(),
    };
  }

  async listFanConfigs(): Promise<FanConfig[]> {
    return (await this.q('SELECT * FROM fan_config ORDER BY point_id')).map(r => this.toFanConfig(r));
  }
  async getFanConfig(pointId: string): Promise<FanConfig | null> {
    const [r] = await this.q('SELECT * FROM fan_config WHERE point_id=$1', [pointId]);
    return r ? this.toFanConfig(r) : null;
  }
  async upsertFanConfig(c: FanConfig): Promise<FanConfig> {
    await this.q(`INSERT INTO fan_config (point_id,enabled,auto_mode,start_threshold_v,stop_threshold_v,relay,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,now())
      ON CONFLICT (point_id) DO UPDATE SET enabled=EXCLUDED.enabled, auto_mode=EXCLUDED.auto_mode,
        start_threshold_v=EXCLUDED.start_threshold_v, stop_threshold_v=EXCLUDED.stop_threshold_v,
        relay=EXCLUDED.relay, updated_at=now()`,
      [c.pointId, c.enabled, c.autoMode, c.startThresholdV, c.stopThresholdV, JSON.stringify(c.relay)]);
    return (await this.getFanConfig(c.pointId))!;
  }

  async insertAudit(a: CommandAudit): Promise<void> {
    await this.q(`INSERT INTO command_audit (id,point_id,command,source,operator,result,message,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [a.id, a.pointId, a.command, a.source, a.operator, a.result, a.message, a.createdAt]);
  }
  async listAudit(limit: number): Promise<CommandAudit[]> {
    return (await this.q('SELECT * FROM command_audit ORDER BY created_at DESC LIMIT $1', [limit]))
      .map(r => ({
        id: String(r.id), pointId: String(r.point_id), command: String(r.command) as CommandAudit['command'],
        source: String(r.source) as CommandAudit['source'], operator: String(r.operator),
        result: String(r.result) as CommandAudit['result'], message: String(r.message),
        createdAt: new Date(String(r.created_at)).toISOString(),
      }));
  }

  async insertAlarmEvent(e: AlarmEvent): Promise<void> {
    await this.q(`INSERT INTO alarm_event (id,point_id,area,level,peak_v,start_time,end_time,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [e.id, e.pointId, e.area, e.level, e.peakV, e.startTime, e.endTime, e.status]);
  }
  async closeAlarmEvents(pointId: string, endTime: string): Promise<void> {
    await this.q("UPDATE alarm_event SET end_time=$2, status='closed' WHERE point_id=$1 AND status='active'", [pointId, endTime]);
  }
  async listAlarmEvents(q: AlarmQuery): Promise<AlarmPage> {
    // 基础条件（厂区 / 状态 / 时间窗）：等级胶囊的条数按这批算，忽略等级自身筛选
    const base: string[] = [];
    const bp: unknown[] = [];
    if (q.pointId) { bp.push(q.pointId); base.push(`point_id=$${bp.length}`); }
    if (q.area) { bp.push(q.area); base.push(`area=$${bp.length}`); }
    if (q.status) { bp.push(q.status); base.push(`status=$${bp.length}`); }
    if (q.fromTime) { bp.push(q.fromTime); base.push(`start_time>=$${bp.length}`); }
    if (q.toTime) { bp.push(q.toTime); base.push(`start_time<=$${bp.length}`); }
    const bw = base.length ? `WHERE ${base.join(' AND ')}` : '';
    const facets: AlarmPage['facets'] = { 1: 0, 2: 0, 3: 0 };
    const fRows = await this.q(`SELECT level, count(*)::int AS n FROM alarm_event ${bw} GROUP BY level`, bp);
    for (const r of fRows) {
      const lv = num(r.level);
      if (lv === 1 || lv === 2 || lv === 3) facets[lv] = num(r.n);
    }
    const where = [...base];
    const p = [...bp];
    const levels = q.levels?.length ? q.levels : q.level !== undefined ? [q.level] : [];
    if (levels.length) {
      where.push(`level IN (${levels.map((_, i) => `$${p.length + i + 1}`).join(',')})`);
      p.push(...levels);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [c] = await this.q(`SELECT count(*)::int AS n FROM alarm_event ${w}`, p);
    const rows = await this.q(`SELECT * FROM alarm_event ${w} ORDER BY start_time DESC LIMIT $${p.length + 1} OFFSET $${p.length + 2}`,
      [...p, q.limit, q.offset]);
    return {
      total: num(c.n),
      facets,
      rows: rows.map(r => ({
        id: String(r.id), pointId: String(r.point_id), area: String(r.area),
        level: num(r.level) as AlarmEvent['level'], peakV: num(r.peak_v),
        startTime: new Date(String(r.start_time)).toISOString(),
        endTime: r.end_time ? new Date(String(r.end_time)).toISOString() : null,
        status: String(r.status) as AlarmEvent['status'],
      })),
    };
  }

  /* ---------------- 历史采样 ---------------- */

  async appendHistory(rows: HistorySample[]): Promise<void> {
    if (!rows.length) return;
    const values: string[] = [];
    const params: unknown[] = [];
    rows.forEach((r, i) => {
      const b = i * 6;
      values.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6})`);
      params.push(r.pointId, r.t, r.v, r.level, r.temperature, r.humidity);
    });
    await this.q(
      `INSERT INTO sensor_history (point_id,ts,v,level,temperature,humidity) VALUES ${values.join(',')}`,
      params,
    );
  }

  private toHistoryRow(r: Row): HistoryRow {
    return {
      t: new Date(String(r.ts)).toISOString(),
      v: num(r.v),
      level: num(r.level) as AlarmLevel,
      temperature: r.temperature == null ? null : num(r.temperature),
      humidity: r.humidity == null ? null : num(r.humidity),
    };
  }

  async queryHistory(pointId: string, from: string, to: string, limit: number): Promise<HistoryPage> {
    const where = 'WHERE point_id=$1 AND ts>=$2 AND ts<=$3';
    const p = [pointId, from, to];
    const [c] = await this.q(`SELECT COUNT(*)::int AS n FROM sensor_history ${where}`, p);
    const total = num(c?.n ?? 0);
    const take = Math.max(1, Math.trunc(limit) || 1000);
    const rows = await this.q(
      `SELECT ts,v,level,temperature,humidity FROM sensor_history ${where} ORDER BY ts DESC LIMIT ${take}`,
      p,
    );
    return { total, rows: rows.map(r => this.toHistoryRow(r)).reverse() };
  }

  async pruneHistory(before: string): Promise<number> {
    const [c] = await this.q('SELECT COUNT(*)::int AS n FROM sensor_history WHERE ts<$1', [before]);
    const n = num(c?.n ?? 0);
    if (n > 0) await this.q('DELETE FROM sensor_history WHERE ts<$1', [before]);
    return n;
  }

  async saveRefreshToken(hash: string, expiresAt: string, userId: string): Promise<void> {
    await this.q(`INSERT INTO refresh_token (token_hash,user_id,expires_at) VALUES ($1,$2,$3)
      ON CONFLICT (token_hash) DO UPDATE SET user_id=EXCLUDED.user_id, expires_at=EXCLUDED.expires_at`,
      [hash, userId, expiresAt]);
  }
  async takeRefreshToken(hash: string): Promise<string | null> {
    const [r] = await this.q('DELETE FROM refresh_token WHERE token_hash=$1 AND expires_at > now() RETURNING user_id', [hash]);
    return r ? String(r.user_id) : null;
  }
  async deleteRefreshToken(hash: string): Promise<void> {
    await this.q('DELETE FROM refresh_token WHERE token_hash=$1', [hash]);
  }

  private toUser(r: Row): AppUser {
    return {
      id: String(r.id), username: String(r.username), passwordHash: String(r.password_hash),
      role: String(r.role) as AppUser['role'], enabled: bool(r.enabled), ver: num(r.ver),
      createdAt: new Date(String(r.created_at)).toISOString(),
      lastLoginAt: r.last_login_at ? new Date(String(r.last_login_at)).toISOString() : null,
    };
  }
  async getUserByUsername(username: string): Promise<AppUser | null> {
    const [r] = await this.q('SELECT * FROM app_user WHERE username=$1', [username]);
    return r ? this.toUser(r) : null;
  }
  async getUserById(id: string): Promise<AppUser | null> {
    const [r] = await this.q('SELECT * FROM app_user WHERE id=$1', [id]);
    return r ? this.toUser(r) : null;
  }
  async listUsers(): Promise<AppUser[]> {
    return (await this.q('SELECT * FROM app_user ORDER BY created_at, username')).map(r => this.toUser(r));
  }
  async insertUser(u: AppUser): Promise<void> {
    await this.q(`INSERT INTO app_user (id,username,password_hash,role,enabled,ver,created_at,last_login_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [u.id, u.username, u.passwordHash, u.role, u.enabled, u.ver, u.createdAt, u.lastLoginAt]);
  }
  async updateUser(u: AppUser): Promise<void> {
    await this.q(`UPDATE app_user SET username=$2,password_hash=$3,role=$4,enabled=$5,ver=$6,last_login_at=$7 WHERE id=$1`,
      [u.id, u.username, u.passwordHash, u.role, u.enabled, u.ver, u.lastLoginAt]);
  }
  async deleteUser(id: string): Promise<void> { await this.q('DELETE FROM app_user WHERE id=$1', [id]); }

  async close(): Promise<void> { await this.pool.end(); }
}
