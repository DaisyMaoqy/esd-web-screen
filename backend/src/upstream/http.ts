import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';
import { upstreamError } from '../errors/AppError.js';
import { defaultFanConfig, defaultUpstreamParams } from '../db/store.js';
import type {
  AcqLink, AlarmLevel, BuzzerConfig, FanConfig, FanStatus, HistoryRow, LevelConfig, OfflineEvent,
  PointSnapshot, Reading, RelayConfig, UpstreamParams, UpstreamSnapshot,
} from '../shared/types.js';
import type { CommandResult, FanCommand, HistoryQuery, ParamsWriteResult, RelayProbeResult, UpstreamClient } from './UpstreamClient.js';
import { coilAction } from './relayFrame.js';

type AnyObj = Record<string, any>;
const asArray = (v: unknown): AnyObj[] => Array.isArray(v) ? v : [];
const str = (v: unknown, fallback = ''): string => v === null || v === undefined ? fallback : String(v);
const num = (v: unknown, fallback = 0): number => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };

/**
 * 第三方字段映射集中在这里。契约（建议第三方按此提供）：
 *   GET {UPSTREAM_SNAPSHOT_PATH}  -> { points:[{id,code,area,name,fieldV,fanStatus,online,temperature,humidity,updatedAt}] }
 *   GET {UPSTREAM_READINGS_PATH}  -> { readings:[{id,area,point,valueV,temperature,humidity,time}] } | 数组
 *   GET {UPSTREAM_OFFLINE_PATH}   -> { offlineEvents:[{id,area,point,status,time}] } | 数组
 *   POST {UPSTREAM_COMMAND_PATH}  -> { accepted:boolean, message?:string }
 *       请求体 {command, relay, coilAction, ts}：coilAction 由后端按 command + reverseDirection 算好，
 *       close=闭合帧 / open=断开帧，第三方网关无需再解释「反转开关方向」。
 *   POST {UPSTREAM_RELAY_TEST_PATH} -> { reachable:boolean, message?:string }（只读探测，禁止下发控制帧）
 *   GET  {UPSTREAM_HISTORY_PATH}    -> ?pointId=&from=&to=&limit=
 *        { rows:[{t, v, temperature, humidity}] } | 数组；v 单位 V（建议第三方已换算，勿再乘 1000）
 *        level 由本服务按当前阈值重算，第三方无需提供
 *   GET  {UPSTREAM_PARAMS_PATH}     -> { global:{levels,buzzer}, fans:[...], links:[...], areas:[...], version, updatedAt }
 *   PUT  {UPSTREAM_PARAMS_PATH}     -> { accepted:boolean, message?:string }；请求体为同一份参数文档
 *        （只读提供方用 UPSTREAM_PARAMS_WRITE=readonly 关闭写入）
 * 字段名不一致时，只需改下面的 normalize 函数 / 命令体组装。
 */
export function normalizePoints(v: unknown): PointSnapshot[] {
  const rows = asArray((v as AnyObj)?.points ?? (v as AnyObj)?.data?.points ?? v);
  return rows.map((r, i) => {
    const area = str(r.area ?? r.factory ?? r.plant, '其他');
    const name = str(r.name ?? r.pointName ?? r.deviceName ?? r.label, `点位${i + 1}`);
    const fanStatus = str(r.fanStatus ?? r.fan_state ?? r.status, 'stop');
    return {
      id: str(r.id ?? r.pointId ?? r.deviceId, `P${String(i + 1).padStart(2, '0')}`),
      code: str(r.code ?? r.channel ?? r.deviceCode, `FAN ${String(i + 1).padStart(2, '0')}`),
      area, name,
      fieldV: num(r.fieldV ?? r.voltage ?? r.value ?? r.field),
      level: 0 as AlarmLevel, levelLabel: '无',
      fanStatus: (['run', 'stop', 'fault', 'unconfigured'].includes(fanStatus) ? fanStatus : 'stop') as FanStatus,
      fanLabel: '',
      online: r.online === undefined ? true : Boolean(r.online),
      temperature: r.temperature === null || r.temperature === undefined ? null : num(r.temperature),
      humidity: r.humidity === null || r.humidity === undefined ? null : num(r.humidity),
      updatedAt: str(r.updatedAt ?? r.time, new Date().toISOString()),
    };
  });
}

export function normalizeReadings(v: unknown): Reading[] {
  const rows = asArray((v as AnyObj)?.readings ?? (v as AnyObj)?.data?.readings ?? v);
  return rows.map((r, i) => ({
    id: str(r.id, `R${i}`),
    // 上游给了设备编号就带上，供「点行打开点位详情」用它精确定位
    pointId: str(r.pointId ?? r.deviceId ?? r.sensorNumber, '') || undefined,
    area: str(r.area, '-'), point: str(r.point ?? r.pointName, '-'),
    valueV: num(r.valueV ?? r.value ?? r.voltage), level: 0 as AlarmLevel,
    temperature: str(r.temperature, '--'), humidity: str(r.humidity, '--'),
    time: str(r.time ?? r.timestamp, ''),
  }));
}

export function normalizeOffline(v: unknown): OfflineEvent[] {
  const rows = asArray((v as AnyObj)?.offlineEvents ?? (v as AnyObj)?.data?.offlineEvents ?? v);
  return rows.map((r, i) => ({
    id: str(r.id, `O${i}`), area: str(r.area, '-'), point: str(r.point ?? r.pointName, '-'),
    status: str(r.status, '离线'), time: str(r.time ?? r.timestamp, ''),
  }));
}

/** 第三方历史采样 → 领域模型；只归一字段，等级留给服务层按当前阈值重算（避免双口径） */
export function normalizeHistory(v: unknown): HistoryRow[] {
  const rows = asArray(
    (v as AnyObj)?.rows ?? (v as AnyObj)?.data?.rows ?? (v as AnyObj)?.history ??
    (v as AnyObj)?.samples ?? (v as AnyObj)?.data ?? v,
  );
  return rows.map(r => ({
    t: str(r.t ?? r.ts ?? r.time ?? r.timestamp ?? r.sampleTime, ''),
    v: num(r.v ?? r.valueV ?? r.value ?? r.voltage ?? r.fieldV),
    level: 0 as AlarmLevel,
    temperature: r.temperature === null || r.temperature === undefined ? null : num(r.temperature),
    humidity: r.humidity === null || r.humidity === undefined ? null : num(r.humidity),
  })).filter(r => r.t);
}

/* ===== 工艺参数归一化：只此一处适配第三方字段，服务层不感知供应商差异 ===== */

const obj = (v: unknown): AnyObj => (v && typeof v === 'object' && !Array.isArray(v) ? v as AnyObj : {});

function normLevels(v: unknown, fb: LevelConfig): LevelConfig {
  const o = obj(v);
  return {
    level1: num(o.level1 ?? o.lv1 ?? o.level_1 ?? o.first, fb.level1),
    level2: num(o.level2 ?? o.lv2 ?? o.level_2 ?? o.second, fb.level2),
    level3: num(o.level3 ?? o.lv3 ?? o.level_3 ?? o.third, fb.level3),
  };
}

function normBuzzer(v: unknown, fb: BuzzerConfig): BuzzerConfig {
  const o = obj(v);
  return {
    enabled: o.enabled === undefined ? fb.enabled : Boolean(o.enabled),
    lv1: o.lv1 === undefined ? fb.lv1 : Boolean(o.lv1),
    lv2: o.lv2 === undefined ? fb.lv2 : Boolean(o.lv2),
    lv3: o.lv3 === undefined ? fb.lv3 : Boolean(o.lv3),
  };
}

function normRelay(v: unknown, fb: RelayConfig): RelayConfig {
  const o = obj(v);
  const rev = o.reverseDirection ?? o.reverse_direction ?? o.reverse;
  return {
    enabled: o.enabled === undefined ? fb.enabled : Boolean(o.enabled),
    host: str(o.host ?? o.ip, fb.host),
    port: num(o.port, fb.port),
    slaveId: num(o.slaveId ?? o.slave_id ?? o.slave, fb.slaveId),
    doChannel: num(o.doChannel ?? o.do_channel ?? o.do ?? o.channel, fb.doChannel),
    reverseDirection: rev === undefined ? fb.reverseDirection : Boolean(rev),
  };
}

function normFanConfig(v: unknown, fb: FanConfig): FanConfig {
  const o = obj(v);
  return {
    pointId: str(o.pointId ?? o.point_id ?? o.id ?? o.deviceId, fb.pointId),
    enabled: o.enabled === undefined ? fb.enabled : Boolean(o.enabled),
    autoMode: Boolean(o.autoMode ?? o.auto_mode ?? false),
    startThresholdV: num(o.startThresholdV ?? o.start_threshold_v ?? o.startV, fb.startThresholdV),
    stopThresholdV: num(o.stopThresholdV ?? o.stop_threshold_v ?? o.stopV, fb.stopThresholdV),
    relay: normRelay(o.relay ?? o, fb.relay),
    updatedAt: str(o.updatedAt ?? o.updated_at, new Date().toISOString()),
  };
}

function normLink(v: unknown): AcqLink {
  const o = obj(v);
  return {
    linkId: str(o.linkId ?? o.link_id ?? o.id, ''),
    host: str(o.host ?? o.ip, ''),
    port: num(o.port, 4001),
    interval: num(o.interval ?? o.interval_ms ?? o.intervalMs, 1000),
    timeout: num(o.timeout ?? o.timeout_ms ?? o.timeoutMs, 3000),
    retries: num(o.retries, 1),
    protocol: (str(o.protocol, 'rtu') === 'tcp' ? 'tcp' : 'rtu'),
    mock: Boolean(o.mock ?? false),
    enabled: Boolean(o.enabled ?? false),
    slaves: asArray(o.slaves ?? o.channels ?? o.devices).map(s => ({
      slave: num(s.slave ?? s.slaveId ?? s.slave_id, 1),
      deviceId: str(s.deviceId ?? s.device_id ?? s.id, ''),
      label: str(s.label ?? s.name ?? s.pointName, ''),
      levels: s.levels || s.level1 ? normLevels(s.levels ?? s, { level1: 200, level2: 600, level3: 1300 }) : null,
    })),
  };
}

/** 第三方参数文档 → 本系统领域模型；缺失字段由默认种子补齐，便于分批对接 */
export function normalizeParams(v: unknown): UpstreamParams {
  const seed = defaultUpstreamParams();
  const root = obj(v);
  const o = obj(root.data ?? root.params ?? root);
  const g = obj(o.global ?? o.config ?? o.thresholds ?? o);
  const fanRows = asArray(o.fans ?? o.fanConfigs ?? o.fan_configs ?? o.pointFans);
  const linkRows = asArray(o.links ?? o.acqLinks ?? o.acq_links);
  const areaRows = asArray(o.areas ?? o.areaOptions ?? o.factories);
  return {
    global: { levels: normLevels(g.levels ?? g, seed.global.levels), buzzer: normBuzzer(g.buzzer ?? g.sound, seed.global.buzzer) },
    fans: fanRows.map(f => normFanConfig(f, defaultFanConfig(''))).filter(f => f.pointId),
    links: (linkRows.length ? linkRows : seed.links.map(l => l as unknown as AnyObj)).map(normLink).filter(l => l.linkId),
    areas: (areaRows.length ? areaRows : seed.areas.map(a => a as unknown as AnyObj))
      .map(a => ({ prefix: str(a.prefix ?? a.code, ''), name: str(a.name ?? a.label, '') })).filter(a => a.prefix),
    version: num(o.version, seed.version),
    updatedAt: str(o.updatedAt ?? o.updated_at ?? o.ts, new Date().toISOString()),
  };
}

export class HttpUpstreamClient implements UpstreamClient {
  readonly name = 'http';
  private readonly base = (env.UPSTREAM_BASE_URL ?? '').replace(/\/$/, '');

  private async get(path: string, query?: Record<string, string | number>): Promise<unknown> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${env.UPSTREAM_TOKEN}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(env.UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`第三方 GET ${path} 返回 ${res.status}`);
    return res.json();
  }

  /** 历史回放：第三方采样库提供，字段别名由 normalizeHistory 一处适配 */
  async fetchHistory(q: HistoryQuery): Promise<HistoryRow[]> {
    const raw = await this.get(env.UPSTREAM_HISTORY_PATH, q as unknown as Record<string, string | number>);
    return normalizeHistory(raw).slice(0, q.limit);
  }

  /** 工艺参数（阈值/风机/链路点位）唯一权威源 */
  async fetchParams(): Promise<UpstreamParams> {
    return normalizeParams(await this.get(env.UPSTREAM_PARAMS_PATH));
  }

  /** 管理员编辑配置后写回第三方；不落本地库，避免双主源 */
  async saveParams(p: UpstreamParams): Promise<ParamsWriteResult> {
    let res: Response;
    try {
      res = await fetch(this.base + env.UPSTREAM_PARAMS_PATH, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${env.UPSTREAM_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(p),
        signal: AbortSignal.timeout(env.UPSTREAM_TIMEOUT_MS),
      });
    } catch (err) {
      logger.error('upstream_params_network_error', { message: err instanceof Error ? err.message : String(err) });
      throw upstreamError('第三方参数保存接口网络不可达');
    }
    if (!res.ok) {
      logger.warn('upstream_params_rejected', { status: res.status });
      throw upstreamError(`第三方拒绝保存参数（HTTP ${res.status}）；若仅提供读接口请设 UPSTREAM_PARAMS_WRITE=readonly`);
    }
    const body = await res.json().catch(() => ({})) as AnyObj;
    return { accepted: body.accepted !== false, message: str(body.message, '参数已保存至第三方') };
  }

  async fetchSnapshot(): Promise<UpstreamSnapshot> {
    const [p, r, o] = await Promise.all([
      this.get(env.UPSTREAM_SNAPSHOT_PATH),
      this.get(env.UPSTREAM_READINGS_PATH, { limit: 12 }),
      this.get(env.UPSTREAM_OFFLINE_PATH, { limit: 12 }),
    ]);
    const raw = (p as AnyObj)?.overview ?? {};
    return {
      points: normalizePoints(p),
      readings: normalizeReadings(r),
      offlineEvents: normalizeOffline(o),
      overview: { pending: num(raw.pending, 0), networkStatus: str(raw.networkStatus, '监测网络运行正常') },
    };
  }

  async sendCommand(pointId: string, command: FanCommand, relay: RelayConfig): Promise<CommandResult> {
    const path = env.UPSTREAM_COMMAND_PATH.replace('{id}', encodeURIComponent(pointId));
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.UPSTREAM_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          command, relay,
          coilAction: coilAction(command, relay),
          ts: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(env.UPSTREAM_TIMEOUT_MS),
      });
    } catch (err) {
      logger.error('upstream_command_network_error', { pointId, command, message: err instanceof Error ? err.message : String(err) });
      throw upstreamError('第三方控制接口网络不可达');
    }
    if (!res.ok) {
      logger.warn('upstream_command_rejected', { pointId, command, status: res.status });
      throw upstreamError(`第三方拒绝控制命令（HTTP ${res.status}）`);
    }
    const body = await res.json().catch(() => ({})) as AnyObj;
    return { accepted: body.accepted !== false, message: str(body.message, '命令已下发') };
  }

  /** 只读探测：网络/串口服务器是否通畅；失败以 reachable=false 返回，不抛 5xx、不下发控制帧 */
  async testRelay(relay: RelayConfig): Promise<RelayProbeResult> {
    try {
      const res = await fetch(this.base + env.UPSTREAM_RELAY_TEST_PATH, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.UPSTREAM_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ relay }),
        signal: AbortSignal.timeout(env.UPSTREAM_TIMEOUT_MS),
      });
      if (!res.ok) {
        return { reachable: false, message: `探测失败：第三方返回 HTTP ${res.status}（${env.UPSTREAM_RELAY_TEST_PATH} 未提供时属正常）` };
      }
      const body = await res.json().catch(() => ({})) as AnyObj;
      return {
        reachable: body.reachable !== false,
        message: str(body.message, body.reachable === false ? '串口服务器不可达' : '串口服务器网络通畅'),
      };
    } catch (err) {
      logger.warn('relay_probe_failed', { message: err instanceof Error ? err.message : String(err) });
      return { reachable: false, message: '无法连接第三方探测接口，请检查网络与 UPSTREAM_BASE_URL' };
    }
  }
}
