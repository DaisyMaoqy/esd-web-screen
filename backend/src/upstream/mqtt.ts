import mqtt from 'mqtt';
import type { MqttClient } from 'mqtt';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { env } from '../config/env.js';
import { defaultUpstreamParams } from '../db/store.js';
import { logger } from '../shared/logger.js';
import { clockCN, isoBizTime, parseBizTime } from '../shared/time.js';
import type {
  AlarmLevel, FanStatus, HistoryRow, LevelConfig, LiveArea, LiveIoBinding, LiveIoDevice, LiveLink,
  LiveSensor, LiveTopology, OfflineEvent, PointSnapshot, Reading, RelayConfig, UpstreamParams, UpstreamSnapshot,
} from '../shared/types.js';
import type {
  CommandResult, FanCommand, HistoryQuery, ParamsWriteResult, RelayProbeResult, UpstreamClient, UpstreamDiagnostics,
} from './UpstreamClient.js';
import { coilAction } from './relayFrame.js';
import { mqttRawLog } from './rawLog.js';

/** 从原始字节里抠出 msgType（不做完整解析，避免为日志再跑一遍 JSON.parse）；取 1KB 窗口，SensorData 的 msgType 常在数组之后 */
const sniffMsgType = (buf: Buffer): string | undefined => {
  const m = /"msgType"\s*:\s*"([^"]{1,48})"/.exec(buf.subarray(0, 1024).toString('utf8'));
  return m?.[1];
};

/**
 * 第三方 MQTT 上游适配器（方案文档：docs/第三方MQTT融合实施方案.md 阶段 1）。
 *
 * 与 http 适配器的根本差异：MQTT 是推模式，而 UpstreamClient 契约是拉模式。
 * 因此本类自己维护「最新值缓存 + 历史环形缓冲」，fetchSnapshot/fetchHistory 只读内存，不发网络请求。
 *
 * 订阅的数据主题（默认 esd/sensor/data）上会出现的 msgType：
 *   SensorData            → 点位实时值（电压/温湿度/状态）
 *   SensorStat            → 传感器连接状态，转为离线事件
 *   AnalogIoState         → 四路 DO 真实开关状态（每 200ms），风机真实工况的唯一依据
 *   analogIoBindingsRet   → DO 通道与传感器编号的绑定关系（大屏主动查询后才回）
 *   sensorConfigRet       → 传感器配置（取名称/线体，帮助点位命名）
 * 命令主题（默认 esd/sensor/command）用于发布 analogIoBindingsGet / sensorConfigGet / analogIoWrite。
 *
 * 风机控制：第三方协议原稿没有「写 DO」命令，本系统按同族命名自定 analogIoWrite → analogIoWriteRet
 * （完整约定见 docs/风机DO写命令协议-v1.md）：发布后等待回执，超时/拒绝一律返回 accepted=false，
 * 真值仍以设备 200ms 的 AnalogIoState 回传为准，绝不在本地假装写过。
 */

type AnyObj = Record<string, any>;

const asArray = (v: unknown): AnyObj[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): AnyObj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as AnyObj) : {});
const str = (v: unknown, fallback = ''): string => (v === null || v === undefined ? fallback : String(v));
const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const boolOrNull = (v: unknown): boolean | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'true' || v === 'yes') return true;
  if (v === 0 || v === '0' || v === 'false' || v === 'no') return false;
  return null;
};

/** SensorStat.state / SensorData.stat 枚举：0 串口断、1 IP 断、2 传感器超时、4 已断开 */
const OFFLINE_CODES = new Set([0, 1, 2, 4]);
const OFFLINE_NAMES = new Set(['ComDisconnect', 'IpDisconnect', 'SensorTimeout', 'Disconnect']);
/** 在线状态：3 Connect / 5 ValidData / 6 ValidDataNoSave */
const ONLINE_CODES = new Set([3, 5, 6]);

/** 陈旧点位回收时长（ms）：超过该时长无报文、且不在配置清单里的编号，从内存清掉；
 *  被别名归并隐藏的旧编号不等待该时长，直接回收。防止换设备/掉线后旧 serialNumber 长期残留内存。 */
const POINT_PRUNE_MS = 30 * 60_000;

// 时间解析/格式化统一走 shared/time（业务时区北京时间）：上位机 datetime 不带时区，
// 且容器可能跑在 UTC，不能依赖进程本地时区，否则本地/部署显示会差 8 小时。

/** 与 SnapshotService.gradeByVoltage 同口径（只用于 DO 缺失时给风机一个自洽的回落值） */
function grade(v: number, levels: LevelConfig): AlarmLevel {
  const a = Math.abs(v);
  if (a >= levels.level3) return 3;
  if (a >= levels.level2) return 2;
  if (a >= levels.level1) return 1;
  return 0;
}

/**
 * 解析我方上位机上报的三级报警阈值（第三方上位机不发这些字段 → present=false，行为不变）。
 * 兼容写法（见 docs/上位机报警阈值上报协议-v1.md）：
 *   - 对象：`alarmLevels: { level1, level2, level3 }` 或 `levels: { level1, level2, level3 }`
 *   - 平铺：消息/传感器对象上直接带 `level1`、`level2`、`level3`
 * 显式 null / 空串 = 该传感器回退到链路独立阈值/全局阈值。
 * 合法性口径同链路配置校验：0 < level1 < level2 < level3 ≤ 3000，单位 V（大屏按 |电压| 判级）。
 */
export function parseReportedLevels(o: AnyObj): { present: boolean; levels: LevelConfig | null; explicitNull: boolean } {
  const hasNested = o.alarmLevels !== undefined || o.levels !== undefined;
  const nested = o.alarmLevels !== undefined ? o.alarmLevels : o.levels;
  const hasFlat = 'level1' in o || 'level2' in o || 'level3' in o;
  if (!hasNested && !hasFlat) return { present: false, levels: null, explicitNull: false };
  if (nested === null || nested === '') return { present: true, levels: null, explicitNull: true };
  const src = hasNested && nested && typeof nested === 'object' && !Array.isArray(nested) ? obj(nested) : (hasFlat ? o : {});
  const l1 = numOrNull(src.level1);
  const l2 = numOrNull(src.level2);
  const l3 = numOrNull(src.level3);
  const ok = l1 !== null && l2 !== null && l3 !== null && l1 > 0 && l1 < l2 && l2 < l3 && l3 <= 3000;
  return { present: true, levels: ok ? { level1: l1, level2: l2, level3: l3 } : null, explicitNull: false };
}

/** 一路模拟 IO 设备的最新状态（AnalogIoState.data[] 的一条） */
interface IoState {
  ip: string;
  port: number;
  connected: boolean;
  /** DO1~DO4，索引 0~3 */
  do: boolean[];
  ts: number;
}

/** analogIoBindingsRet 中一台 IO 设备的继电器连接/接线扩展参数 */
interface IoDeviceMeta {
  enabled: boolean | null;
  slaveId: number | null;
  channel: number | null;
  invertLogic: boolean | null;
  reverseDirection: boolean | null;
  connectTimeoutMs: number | null;
  reconnectMs: number | null;
  /** 单风机/单 DO 上位机可把当前通道阈值放在设备级；多通道时仍以 bindings[] 为准 */
  threshold: number | null;
  stopThreshold: number | null;
  thresholdMode: string | null;
  thresholdSource: string | null;
  thresholdChannel: number | null;
}

/** 传感器最近一次 SensorData 之外的元信息，供命名与状态判定 */
interface SensorMeta {
  name: string;
  lineId: string;
  unitId: string;
  subUnitId: string;
  /** 从站地址（SensorData.addr / sensorConfigRet.addr） */
  addr: number | null;
  /** 设备型号（sensorConfigRet.deviceType） */
  deviceType: string;
  /** 传感器所在串口服务器 IP/端口（sensorConfigRet.ip / port） */
  ip: string;
  port: number | null;
  /** 设备原始 sensorNumber（点位键是 `${machineId}:${sensorNumber}`，与 DO 绑定对齐时要用原始值） */
  rawNumber?: string;
  /** 所属采集程序（报文 machineId） */
  machineId?: string;
}

export class MqttUpstreamClient implements UpstreamClient {
  readonly name = 'mqtt';

  private client: MqttClient | null = null;
  private connected = false;

  /** 最新点位值：key = sensorNumber */
  private latest = new Map<string, PointSnapshot>();
  /** 每点位最后一条 SensorData 的时间（判在线用） */
  private lastSeen = new Map<string, number>();
  /** 传感器配置（sensorConfigRet 或 SensorData 里带出来的名称/线体） */
  private meta = new Map<string, SensorMeta>();
  /** 网关配置里出现过的传感器（sensorConfigRet），用于区分「网关已配置」与「仅收到过数据」 */
  private configuredSensors = new Set<string>();
  /** SensorStat 最近状态：key = sensorNumber */
  private statState = new Map<string, { code: number; name: string; at: number }>();
  /**
   * 上位机逐传感器上报的三级报警阈值：key = 点位主键 `${machineId}:${sensorNumber}`。
   * 来自 sensorConfigRet 或 SensorData 里的 alarmLevels（我方上位机实现，见 docs/上位机报警阈值上报协议-v1.md）；
   * 第三方上位机不发 → 这里为空，判级回退到链路独立阈值/全局阈值。
   */
  private pointLevels = new Map<string, LevelConfig>();

  /** 模拟 IO 最新状态：key = `${ip}:${port}` */
  private ioStates = new Map<string, IoState>();
  /** DO 绑定关系：key = `${ip}:${port}`，channel(1~4) → 绑定详情（含传感器编号/名称/阈值） */
  private bindings = new Map<string, LiveIoBinding[]>();
  /** 继电器连接/接线参数：key = `${ip}:${port}`，来自 analogIoBindingsRet 设备对象 */
  private ioMeta = new Map<string, IoDeviceMeta>();

  /** 实时点位表：每个传感器只保留最新一条读数（key = sensorNumber，Map 天然去重） */
  private readings = new Map<string, Reading>();
  private history = new Map<string, HistoryRow[]>();
  private offlineEvents: OfflineEvent[] = [];

  private params: UpstreamParams = defaultUpstreamParams();
  /** 联调诊断：收到的报文类型计数与最后一条时间（判断"到底有没有数据进来"） */
  private messageCounts = new Map<string, number>();
  private lastMessageAt: number | null = null;
  /** 工艺参数落盘位置：DATA_DIR 下的 JSON（MQTT 协议无参数接口，本地即权威源，重启不丢） */
  private readonly paramsFile = isAbsolute(env.MQTT_PARAMS_FILE)
    ? env.MQTT_PARAMS_FILE
    : join(env.DATA_DIR, env.MQTT_PARAMS_FILE);
  private bindingsTimer?: NodeJS.Timeout;
  /** 等回执的命令：key = requestId，收到 analogIoWriteRet 时 resolve */
  private pendingAcks = new Map<string, (ack: AnyObj) => void>();
  private seq = 0;

  constructor() {
    const url = env.MQTT_URL;
    if (!url) throw new Error('UPSTREAM_MODE=mqtt 但 MQTT_URL 未配置');
    this.params = this.loadParams();
    this.client = mqtt.connect(url, {
      username: env.MQTT_USERNAME || undefined,
      password: env.MQTT_PASSWORD || undefined,
      // 同一 Broker 上 ClientID 重复会互相顶掉，拼一个进程级随机后缀
      clientId: `${env.MQTT_CLIENT_ID}-${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      reconnectPeriod: env.MQTT_RECONNECT_MS,
      connectTimeout: 10_000,
      clean: true,
      protocolVersion: 4,
    });
    this.wire();
    logger.info('mqtt_connecting', {
      url, topicData: env.MQTT_TOPIC_DATA, topicCommand: env.MQTT_TOPIC_COMMAND, machineId: env.MQTT_MACHINE_ID,
    });
  }

  /* ===================== 连接生命周期 ===================== */

  private wire(): void {
    const c = this.client;
    if (!c) return;
    c.on('connect', () => {
      this.connected = true;
      logger.info('mqtt_connected', { url: env.MQTT_URL, topic: env.MQTT_TOPIC_DATA });
      mqttRawLog.event('connect', { url: env.MQTT_URL, topic: env.MQTT_TOPIC_DATA, machineId: env.MQTT_MACHINE_ID });
      c.subscribe(env.MQTT_TOPIC_DATA, { qos: env.MQTT_QOS as 0 | 1 | 2 }, err => {
        if (err) logger.error('mqtt_subscribe_failed', { message: err.message });
        else logger.info('mqtt_subscribed', { topic: env.MQTT_TOPIC_DATA, qos: env.MQTT_QOS });
        mqttRawLog.event(err ? 'subscribe_failed' : 'subscribe', { topic: env.MQTT_TOPIC_DATA, qos: env.MQTT_QOS, error: err?.message });
      });
      // 重连后立刻重问绑定关系与传感器配置，避免设备侧改动后大屏长时间用旧映射
      this.requestBindings();
      this.requestSensorConfig();
      if (!this.bindingsTimer) {
        this.bindingsTimer = setInterval(() => this.requestBindings(), env.MQTT_BINDINGS_REFRESH_MS);
        this.bindingsTimer.unref();
      }
    });
    c.on('reconnect', () => { logger.warn('mqtt_reconnecting', { afterMs: env.MQTT_RECONNECT_MS }); mqttRawLog.event('reconnect', { afterMs: env.MQTT_RECONNECT_MS }); });
    c.on('close', () => {
      if (this.connected) logger.warn('mqtt_connection_closed', { hint: '保留最后一次快照并整体降级为离线，不清空点位' });
      this.connected = false;
      mqttRawLog.event('close', {});
    });
    c.on('error', err => { logger.error('mqtt_error', { message: err.message }); mqttRawLog.event('error', { message: err.message }); });
    // 原始报文留痕：先落盘再解析，非 JSON / 未知 msgType 也能回溯到原样
    c.on('message', (topic, payload, packet) => {
      const raw = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
      mqttRawLog.record('in', topic, raw, {
        qos: (packet as { qos?: number } | undefined)?.qos,
        retain: (packet as { retain?: boolean } | undefined)?.retain,
        msgType: sniffMsgType(raw),
      });
      this.onPayload(payload as Buffer);
    });
  }

  /** 主动查询 DO 绑定关系（设备回 analogIoBindingsRet） */
  private requestBindings(): void {
    this.publish({
      msgType: 'analogIoBindingsGet',
      machineId: env.MQTT_MACHINE_ID,
      requestId: `req-io-bindings-${++this.seq}`,
    });
  }

  /** 主动查询传感器配置（设备回 sensorConfigRet，用于点位命名与线体分区） */
  private requestSensorConfig(): void {
    this.publish({
      msgType: 'sensorConfigGet',
      machineId: env.MQTT_MACHINE_ID,
      requestId: `req-sensor-config-${++this.seq}`,
    });
  }

  private publish(body: AnyObj): void {
    if (!this.client || !this.connected) return;
    const text = JSON.stringify(body);
    mqttRawLog.record('out', env.MQTT_TOPIC_COMMAND, text, { qos: env.MQTT_QOS, msgType: str(body.msgType, '') });
    this.client.publish(env.MQTT_TOPIC_COMMAND, text, { qos: env.MQTT_QOS as 0 | 1 | 2 });
  }

  /**
   * SensorData 到达间隔实测（每个传感器保留最近 60 个间隔），用于大屏显示「设备采集速度」。
   * 上位机「读取速度」一改，报文节奏随之变化，这里的中位数立刻跟着变，
   * 不需要第三方再开一个读配置的接口（协议里也确无该字段）。
   *
   * 多采集程序场景：测量粒度必须落在传感器上 —— 若按主题统计，一台程序 8 路 × 100ms
   * 会算出 12.5ms 的「报文密度」，那不是采集速度。因此先按 sensorNumber 测，再按
   * 报文里的 machineId 聚合成「每台采集程序一个值」。
   */
  private readonly sampleDeltas = new Map<string, number[]>();
  private readonly lastSampleAt = new Map<string, number>();
  private readonly machineOf = new Map<string, string>();
  /** 每台采集程序（machineId）最后一帧 SensorData 到达时间，用于整机停报整组降级 */
  private readonly machineLastAt = new Map<string, number>();
  /** 按采集程序缓存的离线超时（ms），避免每个点位重复聚合全量间隔中位数 */
  private readonly machineTimeoutCache = new Map<string, number | null>();
  private readonly dataListeners = new Set<() => void>();

  /** 订阅「收到新传感器报文」：供 Poller 做合并推送（窗口由 CadenceController 决定） */
  onData(cb: () => void): () => void {
    this.dataListeners.add(cb);
    return () => { this.dataListeners.delete(cb); };
  }

  private emitData(): void {
    for (const cb of this.dataListeners) {
      try { cb(); } catch { /* 监听器异常不能影响数据入库 */ }
    }
  }

  /**
   * 采集速度实测：每传感器取间隔中位数，再按采集程序聚合。
   * intervalMs 为全场中位数，minIntervalMs 决定大屏推送节奏（跟最快的源走）。
   */
  sampleStats(): {
    intervalMs: number | null;
    hz: number | null;
    samples: number;
    updatedAt: string | null;
    minIntervalMs: number | null;
    maxIntervalMs: number | null;
    machines: Array<{ machineId: string; sensors: number; intervalMs: number | null; offlineTimeoutMs: number | null }>;
  } {
    const median = (arr: number[]): number | null => {
      if (!arr.length) return null;
      const s = [...arr].sort((a, b) => a - b);
      return Math.round(s[Math.floor(s.length / 2)]);
    };
    const perSensor = new Map<string, number>();
    let samples = 0;
    for (const [id, arr] of this.sampleDeltas) {
      samples += arr.length;
      const m = median(arr);
      if (m !== null) perSensor.set(id, m);
    }
    const values = [...perSensor.values()];
    const overall = median(values);
    const machines = new Map<string, number[]>();
    for (const [id, ms] of perSensor) {
      const key = this.machineOf.get(id) ?? 'unknown';
      const list = machines.get(key) ?? [];
      list.push(ms);
      machines.set(key, list);
    }
    const lastAt = Math.max(0, ...this.lastSampleAt.values());
    // 每台采集程序的离线超时：按该机实测节奏 5 倍兜底，再与全局基线取大；无实测节奏时回落基线
    const machineTimeout = (intervalMs: number | null): number | null =>
      intervalMs === null ? null : Math.max(5 * intervalMs, env.MQTT_ONLINE_TIMEOUT_MS);
    return {
      intervalMs: overall,
      hz: overall ? Math.round((1000 / overall) * 10) / 10 : null,
      samples,
      updatedAt: lastAt ? new Date(lastAt).toISOString() : null,
      minIntervalMs: values.length ? Math.min(...values) : null,
      maxIntervalMs: values.length ? Math.max(...values) : null,
      machines: [...machines.entries()].map(([machineId, l]) => {
        const intervalMs = median(l);
        const offlineTimeoutMs = machineTimeout(intervalMs);
        this.machineTimeoutCache.set(machineId, offlineTimeoutMs);
        return { machineId, sensors: l.length, intervalMs, offlineTimeoutMs };
      }),
    };
  }

  private noteSampleArrival(id: string, now: number): void {
    const prev = this.lastSampleAt.get(id) ?? 0;
    this.lastSampleAt.set(id, now);
    // 整机停报降级：记录该点位所属采集程序最后一帧时间
    const machineId = this.machineOf.get(id) ?? id.slice(0, id.lastIndexOf(':'));
    if (machineId) this.machineLastAt.set(machineId, now);
    if (!prev) return;
    const delta = now - prev;
    // 忽略异常间隔（时钟回跳 / 断线重连后的第一条），避免污染中位数
    if (delta < 1 || delta > 600_000) return;
    const arr = this.sampleDeltas.get(id) ?? [];
    arr.push(delta);
    if (arr.length > 60) arr.splice(0, arr.length - 60);
    this.sampleDeltas.set(id, arr);
  }

  /**
   * 点位离线超时：按所属采集程序（machineId）的实测节奏独立判定，
   * 取 `max(5 × 该机间隔, 全局基线 MQTT_ONLINE_TIMEOUT_MS)`；该机无实测节奏时回落全局基线。
   */
  private offlineTimeoutFor(id: string): number {
    const machineId = this.machineOf.get(id);
    if (machineId) {
      const cached = this.machineTimeoutCache.get(machineId);
      if (cached !== undefined && cached !== null) return cached;
      const sample = this.sampleStats().machines.find(m => m.machineId === machineId);
      if (sample?.offlineTimeoutMs !== null && sample?.offlineTimeoutMs !== undefined) {
        return sample.offlineTimeoutMs;
      }
    }
    return env.MQTT_ONLINE_TIMEOUT_MS;
  }

  /**
   * 整机停报降级：所属采集程序已超过 MQTT_MACHINE_SILENT_MS 没有任何点位上报，
   * 则该机全部点位提前判离线（不等各点位单机超时）。从未见过该程序报文的不参与判定。
   */
  private machineSilent(id: string, now: number): boolean {
    const machineId = this.machineOf.get(id);
    if (!machineId) return false;
    const last = this.machineLastAt.get(machineId);
    if (last == null) return false;
    return now - last > env.MQTT_MACHINE_SILENT_MS;
  }

  /**
   * 统一在线判定：MQTT 已连接、点位自带在线态、最近帧新鲜、状态非离线锁存、整机未停报。
   * 快照 / 诊断 / 拓扑三处共用同一口径，避免后续新增离线来源时只改到其中一处导致口径漂移。
   */
  private isOnline(id: string, p: PointSnapshot | undefined, now: number): boolean {
    if (!this.connected || !p || !p.online) return false;
    const fresh = now - (this.lastSeen.get(id) ?? 0) <= this.offlineTimeoutFor(id);
    const stat = this.statState.get(id);
    const statOk = !stat || (!OFFLINE_CODES.has(stat.code) && !OFFLINE_NAMES.has(stat.name));
    return fresh && statOk && !this.machineSilent(id, now);
  }

  /** 回收陈旧/被归并的点位内存：配置清单内的点位即使暂时离线也保留展示，不误删 */
  private pruneStalePoints(now: number): void {
    const hidden = this.hiddenAliases();
    for (const id of [...this.latest.keys()]) {
      const stale = now - (this.lastSeen.get(id) ?? 0) > POINT_PRUNE_MS;
      const keep = this.configuredSensors.has(id);
      if (!hidden.has(id) && (!stale || keep)) continue;
      this.purgePoint(id);
    }
  }

  /** 清空某点位在各内存表中的残留（ readings/history/采样节奏/阈值/状态/元信息 ） */
  private purgePoint(id: string): void {
    this.latest.delete(id);
    this.lastSeen.delete(id);
    this.meta.delete(id);
    this.statState.delete(id);
    this.sampleDeltas.delete(id);
    this.lastSampleAt.delete(id);
    this.machineOf.delete(id);
    this.pointLevels.delete(id);
    this.history.delete(id);
    this.readings.delete(id);
  }

  private countMessage(type: string): void {
    this.messageCounts.set(type, (this.messageCounts.get(type) ?? 0) + 1);
    this.lastMessageAt = Date.now();
  }

  /* ===================== 报文入口 ===================== */

  private onPayload(payload: Buffer): void {
    let msg: AnyObj;
    try {
      msg = obj(JSON.parse(payload.toString('utf8')));
    } catch {
      this.countMessage('非JSON报文');
      logger.warn('mqtt_payload_not_json', { bytes: payload.length });
      return;
    }
    const type = str(msg.msgType, '');
    this.countMessage(type || '无msgType');
    // 回执类型可由环境变量改名（第三方若用别的 msgType，改配置即可）
    if (type === env.MQTT_CMD_WRITE_ACK_MSGTYPE) {
      this.resolveAck(msg);
      return;
    }
    switch (type) {
      case 'SensorData': this.ingestSensorData(msg); break;
      case 'SensorStat': this.ingestSensorStat(msg); break;
      case 'AnalogIoState': this.ingestIoState(msg); break;
      case 'analogIoBindingsRet': this.ingestBindings(msg); break;
      case 'sensorConfigRet': this.ingestSensorConfig(msg); break;
      default:
        // 各 Ret（zeroArgsRet / autoZeroRet）与心跳类消息当前无需消费，避免日志刷屏
        break;
    }
  }

  /**
   * 点位唯一键：多台采集程序可能用重复的 sensorNumber（比如两台都叫 "1"），
   * 只按 sensorNumber 做 Map 键会互相覆盖，所以统一用 `${machineId}:${sensorNumber}`。
   * 界面显示仍用原始编号（PointSnapshot.code / name），不影响观感。
   */
  private pointKeyOf(m: AnyObj, rawSensorNumber: string): string {
    const mid = str(m.machineId) || env.MQTT_MACHINE_ID || 'unknown';
    return `${mid}:${rawSensorNumber}`;
  }

  /**
   * 应用报文里上报的三级阈值（SensorData / sensorConfigRet 的单个传感器对象）。
   * 没带该字段 → 不动（兼容第三方上位机）；合法 → 更新；显式 null → 回退；不合法 → 警告并回退。
   */
  private applyReportedLevels(id: string, o: AnyObj, from: string): void {
    const r = parseReportedLevels(o);
    if (!r.present) return;
    if (r.levels) {
      const prev = this.pointLevels.get(id);
      this.pointLevels.set(id, r.levels);
      if (!prev || prev.level1 !== r.levels.level1 || prev.level2 !== r.levels.level2 || prev.level3 !== r.levels.level3) {
        logger.info('mqtt_sensor_levels_updated', { pointId: id, levels: r.levels, from });
      }
      return;
    }
    if (this.pointLevels.delete(id)) logger.info('mqtt_sensor_levels_cleared', { pointId: id, from });
    if (!r.explicitNull) {
      logger.warn('mqtt_sensor_levels_invalid', {
        pointId: id, from, hint: '阈值须满足 0 < level1 < level2 < level3 ≤ 3000（单位 V），已忽略并回退',
      });
    }
  }

  /** 上位机逐传感器上报的阈值（UpstreamClient 契约）：未上报的点位不在返回对象里 */
  reportedLevels(): Record<string, LevelConfig> {
    const out: Record<string, LevelConfig> = {};
    for (const [id, lv] of this.pointLevels) out[id] = { ...lv };
    return out;
  }

  /** 适配器内部判级用：上位机上报 > 链路独立阈值 > 全局阈值（与 SnapshotService / PointsService 同口径） */
  private levelsOf(id: string): LevelConfig {
    const rep = this.pointLevels.get(id);
    if (rep) return rep;
    for (const l of this.params.links) {
      const s = l.slaves.find(x => x.deviceId === id);
      if (s?.levels) return s.levels;
    }
    return this.params.global.levels;
  }

  private ingestSensorData(m: AnyObj): void {
    const raw = str(m.sensorNumber, '');
    if (!raw) return;
    const id = this.pointKeyOf(m, raw);
    const now = Date.now();
    this.machineOf.set(id, id.slice(0, id.length - raw.length - 1));
    this.noteSampleArrival(id, now);
    this.applyReportedLevels(id, m, 'SensorData');
    const meta = this.meta.get(id);
    const name = str(m.name) || meta?.name || raw;
    const lineId = str(m.lineId) || meta?.lineId || '';
    const unitId = str(m.unitId) || meta?.unitId || '';
    this.meta.set(id, {
      name,
      lineId,
      unitId,
      subUnitId: str(m.subUnitId) || meta?.subUnitId || '',
      addr: numOrNull(m.addr) ?? meta?.addr ?? null,
      deviceType: str(m.deviceType) || meta?.deviceType || '',
      ip: str(m.ip) || meta?.ip || '',
      port: numOrNull(m.port) ?? meta?.port ?? null,
      rawNumber: raw,
      machineId: id.slice(0, id.length - raw.length - 1),
    });

    const rawV = num(m[env.MQTT_VOLTAGE_FIELD], NaN);
    const fieldV = Number.isFinite(rawV) ? rawV * env.MQTT_VOLTAGE_SCALE : Number.NaN;
    const statCode = m.stat === undefined || m.stat === null ? null : num(m.stat, -1);
    // 数据帧自带状态时，以最新一帧自愈纠正历史 SensorStat 锁存的离线态：
    // 上游串口/传感器恢复后未必补发一条在线 SensorStat，只靠 SensorStat 单向翻转会把点位永久卡在离线。
    // 在线码（3/5/6）→ 清掉离线锁存；离线码（0/1/2/4）→ 记录离线；未带 stat 字段 → 沿用历史状态。
    if (statCode !== null) {
      if (ONLINE_CODES.has(statCode)) this.statState.delete(id);
      else if (OFFLINE_CODES.has(statCode)) this.statState.set(id, { code: statCode, name: str(m.statName, ''), at: Date.now() });
    }
    const statInfo = this.statState.get(id);
    const online =
      (statCode === null || !OFFLINE_CODES.has(statCode)) &&
      !(statInfo && OFFLINE_CODES.has(statInfo.code));

    // 温湿度沿用上一次有效值：上位机约每秒才真正采一帧温湿度，中间 2Hz 帧带 temp:0/humi:0 占位，
    // 不能把占位 0 当成真实读数覆盖，否则大屏会在「25.4℃ / 51.5%」与「0.0℃ / 0.0%」之间来回闪。
    // 启动后首帧就是占位则记 null（前端显示 --），等第一条有值帧到位。
    const rawTemp = numOrNull(m.temp);
    const rawHumi = numOrNull(m.humi);
    const tempPlaceholder = rawTemp === 0 && rawHumi === 0;
    const prevPoint = this.latest.get(id);
    const temperature = tempPlaceholder ? (prevPoint?.temperature ?? null) : rawTemp;
    const humidity = tempPlaceholder ? (prevPoint?.humidity ?? null) : rawHumi;

    const point: PointSnapshot = {
      id,
      machineId: id.slice(0, id.length - raw.length - 1),
      code: raw,
      area: lineId || unitId || '其他',
      name,
      fieldV: Number.isFinite(fieldV) ? fieldV : 0,
      level: 0,
      levelLabel: '无',
      fanStatus: 'stop',
      fanLabel: '',
      online,
      temperature,
      humidity,
      updatedAt: isoBizTime(m.datetime),
    };
    this.latest.set(id, point);
    this.lastSeen.set(id, now);

    // 实时点位表：同一传感器每帧覆盖为最新一行；行顺序固定为首次出现顺序，
    // 新点位才追加到末尾——不再 delete+set 甩到末尾，避免表格行随最新报文上下挪动。
    const prevReading = this.readings.get(id);
    this.readings.set(id, {
      id: prevReading?.id ?? `${id}-${now}-${++this.seq}`,
      pointId: id,
      area: point.area,
      point: name,
      valueV: point.fieldV,
      level: 0 as AlarmLevel,
      temperature: point.temperature === null ? '--' : `${point.temperature.toFixed(1)}℃`,
      humidity: point.humidity === null ? '--' : `${point.humidity.toFixed(1)}%`,
      time: clockCN(now),
    });
    // 传感器数量上限保护（正常现场远小于此值）
    if (this.readings.size > 200) this.readings.delete(this.readings.keys().next().value as string);

    // 历史回放：第三方不存历史，这里自攒环形缓冲（重启即清）
    if (Number.isFinite(fieldV) && online) {
      this.recordHistory(id, {
        t: point.updatedAt,
        v: point.fieldV,
        level: grade(point.fieldV, this.levelsOf(id)),
        temperature: point.temperature,
        humidity: point.humidity,
      });
    }
    // 通知 Poller：有新数据，按当前推送窗口合并后刷新一轮
    this.emitData();
  }

  private ingestSensorStat(m: AnyObj): void {
    const raw = str(m.sensorNumber, '');
    if (!raw) return;
    const id = this.pointKeyOf(m, raw);
    const code = num(m.state, -1);
    const name = str(m.stateName, '');
    const offline = OFFLINE_CODES.has(code) || OFFLINE_NAMES.has(name);
    this.statState.set(id, { code, name, at: Date.now() });
    if (!offline) return;

    const cur = this.latest.get(id);
    if (cur) this.latest.set(id, { ...cur, online: false });

    const pointName = cur?.name ?? this.meta.get(id)?.name ?? raw;
    const area = cur?.area ?? this.meta.get(id)?.lineId ?? '其他';
    const time = clockCN();
    // 同一点位短时间重复上报不重复入表
    const dup = this.offlineEvents.find(e => e.point === pointName && e.status === (name || '离线') && e.time === time);
    if (dup) return;
    this.offlineEvents.unshift({
      id: `O-${id}-${Date.now()}`,
      area,
      point: pointName,
      status: name || '离线',
      time,
    });
    if (this.offlineEvents.length > 12) this.offlineEvents.length = 12;
    logger.warn('mqtt_sensor_offline', { sensorNumber: raw, machineId: id.slice(0, id.length - raw.length - 1), state: code, stateName: name, error: str(m.error) });
  }

  private ingestIoState(m: AnyObj): void {
    const now = Date.now();
    for (const d of asArray(m.data)) {
      const ip = str(d.ip, '');
      if (!ip) continue;
      const port = num(d.port, 0);
      this.ioStates.set(`${ip}:${port}`, {
        ip, port,
        connected: d.connected !== false,
        do: [Boolean(d.DO1), Boolean(d.DO2), Boolean(d.DO3), Boolean(d.DO4)],
        ts: now,
      });
    }
    // DO/风机状态变化也要唤醒一轮快照刷新，不必等下一帧 SensorData
    this.emitData();
  }

  private ingestBindings(m: AnyObj): void {
    const devices = asArray(obj(m.data).devices ?? m.devices);
    if (!devices.length) {
      logger.warn('mqtt_bindings_empty', { hint: '第三方未配置模拟 IO 设备，风机工况将回落为电压派生' });
      return;
    }
    const next = new Map<string, LiveIoBinding[]>();
    const nextMeta = new Map<string, IoDeviceMeta>();
    for (const d of devices) {
      const ip = str(d.ip, '');
      const port = num(d.port, 0);
      if (!ip) continue;
      const key = `${ip}:${port}`;
      const deviceChannel = numOrNull(d.channel ?? d.doIndex);
      const deviceThreshold = numOrNull(
        d.threshold ?? d.startThreshold ?? d.startThresholdV
      );
      const deviceStopThreshold = numOrNull(
        d.stopThreshold ?? d.stopThresholdV ?? d.offThreshold ?? d.releaseThreshold
      );
      const deviceThresholdMode = str(d.thresholdMode ?? d.thresholdSource, '') || null;
      const rawBindings = asArray(d.bindings)
        .map((b) => ({
          channel: num(b.channel, 0),
          sensorNumber: str(b.sensorNumber, ''),
          sensorName: str(b.sensorName, ''),
          threshold: numOrNull(b.threshold ?? b.startThreshold ?? b.startThresholdV),
          stopThreshold: numOrNull(
            b.stopThreshold ?? b.stopThresholdV ?? b.offThreshold ?? b.releaseThreshold
          ),
          thresholdMode: str(b.thresholdMode ?? b.thresholdSource, '') || null,
        }))
        .filter((b) => b.channel >= 1 && b.channel <= 4 && b.sensorNumber);

      // 单风机/单 DO 上位机常把当前阈值放在设备级；多通道设备只在活动 DO 路使用该兜底。
      const activeChannel = deviceChannel && rawBindings.some((b) => b.channel === deviceChannel)
        ? deviceChannel
        : rawBindings.length === 1
          ? rawBindings[0].channel
          : null;

      nextMeta.set(key, {
        enabled: boolOrNull(d.enabled),
        slaveId: numOrNull(d.slaveId),
        channel: deviceChannel,
        invertLogic: boolOrNull(d.invertLogic),
        reverseDirection: boolOrNull(d.reverseDirection),
        connectTimeoutMs: numOrNull(d.connectTimeoutMs ?? d.connectTimeout),
        reconnectMs: numOrNull(d.reconnectMs),
        threshold: deviceThreshold,
        stopThreshold: deviceStopThreshold,
        thresholdMode: deviceThresholdMode,
        thresholdSource: deviceThresholdMode,
        thresholdChannel: activeChannel,
      });

      const list: LiveIoBinding[] = [];
      for (const b of rawBindings) {
        const isActiveChannel = activeChannel === b.channel;
        const threshold = b.threshold ?? (isActiveChannel ? deviceThreshold : null);
        const stopThreshold = b.stopThreshold ?? (isActiveChannel ? deviceStopThreshold : null);
        const thresholdMode = b.thresholdMode ?? (isActiveChannel ? deviceThresholdMode : null);
        list.push({
          channel: b.channel,
          sensorNumber: b.sensorNumber,
          sensorName: b.sensorName,
          threshold,
          // 停止阈值未在绑定级上报时，按活动 DO 路的设备级字段兜底；仍无值则网页显示「--」。
          stopThreshold,
          thresholdMode,
          startThreshold: threshold,
          stopThresholdV: stopThreshold,
        });
      }
      next.set(key, list);
    }
    this.bindings = next;
    this.ioMeta = nextMeta;
    logger.info('mqtt_bindings_ready', {
      devices: next.size,
      channels: [...next.values()].reduce((n, list) => n + list.length, 0),
    });
  }

  private ingestSensorConfig(m: AnyObj): void {
    const sensors = obj(obj(m.data).sensors ?? m.sensors);
    for (const [key, v] of Object.entries(sensors)) {
      const s = obj(v);
      const raw = str(s.serialNumber) || key;
      if (!raw) continue;
      const id = this.pointKeyOf(m, raw);
      const mid = id.slice(0, id.length - raw.length - 1);
      const prev = this.meta.get(id);
      this.meta.set(id, {
        name: str(s.name) || prev?.name || raw,
        lineId: str(s.lineId) || prev?.lineId || '',
        unitId: str(s.unitId) || prev?.unitId || '',
        subUnitId: str(s.subUnitId) || prev?.subUnitId || '',
        addr: numOrNull(s.addr) ?? prev?.addr ?? null,
        deviceType: str(s.deviceType) || prev?.deviceType || '',
        ip: str(s.ip) || prev?.ip || '',
        port: numOrNull(s.port) ?? prev?.port ?? null,
        rawNumber: raw,
        machineId: mid,
      });
      this.configuredSensors.add(id);
      // 我方上位机在此上报每传感器三级阈值（alarmLevels / levels / 平铺 level1~3）；第三方无此字段则不动
      this.applyReportedLevels(id, s, 'sensorConfigRet');
    }
    logger.info('mqtt_sensor_config_ready', { count: Object.keys(sensors).length });
  }

  /* ===================== 风机真实状态 ===================== */

  /** 由 AnalogIoState + 绑定关系推出真实工况；映射缺失/帧过期返回 undefined（由调用方回落派生） */
  private fanStatusFromDo(pointId: string): FanStatus | undefined {
    // 绑定关系里的 sensorNumber 是设备原始编号，点位键带 machineId 前缀，这里要回退到原始编号比对
    const raw = this.meta.get(pointId)?.rawNumber ?? pointId;
    let target: { key: string; channel: number } | null = null;
    for (const [key, list] of this.bindings) {
      const hit = list.find((b) => b.sensorNumber === raw);
      if (hit) { target = { key, channel: hit.channel }; break; }
    }
    if (!target) return undefined;
    const io = this.ioStates.get(target.key);
    if (!io) return undefined;
    // 200ms 一帧，超过 stale 阈值说明 IO 设备/连接已失联，按未知处理
    if (Date.now() - io.ts > env.MQTT_IO_STALE_MS) return undefined;
    if (!io.connected) return 'fault';
    return io.do[target.channel - 1] ? 'run' : 'stop';
  }

  /* ===================== 工艺参数持久化（DATA_DIR） ===================== */

  /**
   * 启动加载：DATA_DIR 下的 JSON 是本模式唯一权威源。
   * 文件缺失 → 用默认种子建盘；文件损坏 → 记警告回落种子（服务照常起，不让坏文件带歪阈值）。
   */
  private loadParams(): UpstreamParams {
    if (!existsSync(this.paramsFile)) {
      const seed = defaultUpstreamParams();
      this.persistParams(seed);
      logger.info('mqtt_params_seeded', { file: this.paramsFile, version: seed.version });
      return seed;
    }
    try {
      const raw = JSON.parse(readFileSync(this.paramsFile, 'utf8')) as UpstreamParams;
      if (!raw?.global?.levels || !Array.isArray(raw.links) || !Array.isArray(raw.areas) || !Array.isArray(raw.fans)) {
        throw new Error('结构不完整（缺少 global.levels / links / areas / fans）');
      }
      logger.info('mqtt_params_loaded', {
        file: this.paramsFile, version: raw.version,
        levels: raw.global.levels, links: raw.links.length, fans: raw.fans.length,
      });
      const copy = structuredClone(raw);
      if (this.migratePointKeys(copy)) {
        this.persistParams(copy);
        logger.info('mqtt_params_pointkey_migrated', {
          file: this.paramsFile,
          hint: '点位键已从 sensorNumber 迁移为 machineId:sensorNumber（多采集程序可共存）',
        });
      }
      return copy;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('mqtt_params_load_failed', { file: this.paramsFile, message: msg, hint: '已回落默认种子，修改配置后会自动覆盖该文件' });
      return defaultUpstreamParams();
    }
  }

  /** 原子写：先写 .tmp 再 rename，避免断电/并发下留下半截 JSON 把下次启动带崩 */
  /**
   * 兼容历史参数文件：点位键由 sensorNumber 升级为 machineId:sensorNumber。
   * 老文件里的 fans[].pointId 与 links[].slaves[].deviceId 都没有 machineId 前缀，
   * 按当前 MQTT_MACHINE_ID 补前缀（多台采集程序接入时，新文件会自己带前缀，不会重复补）。
   * 返回是否改动过（改动过就写回文件）。
   */
  private migratePointKeys(p: UpstreamParams): boolean {
    const mid = env.MQTT_MACHINE_ID || 'unknown';
    const needPrefix = (k: string): boolean => Boolean(k) && !k.includes(':');
    let changed = false;
    for (const f of p.fans ?? []) {
      if (needPrefix(f.pointId)) {
        f.pointId = `${mid}:${f.pointId}`;
        changed = true;
      }
    }
    for (const l of p.links ?? []) {
      for (const s of l.slaves ?? []) {
        if (needPrefix(s.deviceId)) {
          s.deviceId = `${mid}:${s.deviceId}`;
          changed = true;
        }
      }
    }
    return changed;
  }

  private persistParams(p: UpstreamParams): void {
    try {
      mkdirSync(dirname(this.paramsFile), { recursive: true });
      const tmp = `${this.paramsFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(p, null, 2), 'utf8');
      renameSync(tmp, this.paramsFile);
    } catch (err) {
      logger.error('mqtt_params_persist_failed', { file: this.paramsFile, message: err instanceof Error ? err.message : String(err) });
    }
  }

  /* ===================== UpstreamClient 契约 ===================== */

  /**
   * 同一台物理传感器的多个上报编号归并（返回应当隐藏的点位键）。
   *
   * 现场换设备 / 改型号时，上位机会给**同一个串口服务器、同一个从站地址**换一个 serialNumber
   * （实测：`M03A-01` → `M03A-011`），旧编号的读数还留在内存里，于是同一个传感器在大屏卡片、
   * 实时表、链路配置里出现两条，其中一条永远「离线」而且再也回不来。
   *
   * 归并口径：**同一 ip:port + 同一从站地址 + 同一点位名称**（厂区也一致）视为同一台设备，
   * 只保留最后上报最新的那个编号，其余隐藏——不是简单静默掉，值/型号/厂区都取最新那条，
   * 所以显示的数据不受影响。名字或地址任一不同则不合并（那多半是真配置错了，留出来才看得见）。
   */
  private hiddenAliases(): Set<string> {
    const groups = new Map<string, string[]>();
    for (const [id, m] of this.meta) {
      if (m.addr === null || !m.ip || !m.name.trim()) continue;
      const key = `${m.ip}:${m.port ?? ''}#${m.addr}#${m.lineId}#${m.name}`;
      const arr = groups.get(key);
      if (arr) arr.push(id);
      else groups.set(key, [id]);
    }
    const hide = new Set<string>();
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      const fresh = [...ids].sort((a, b) => (this.lastSeen.get(b) ?? 0) - (this.lastSeen.get(a) ?? 0));
      for (const id of fresh.slice(1)) hide.add(id);
    }
    return hide;
  }

  async fetchSnapshot(): Promise<UpstreamSnapshot> {
    const now = Date.now();
    this.pruneStalePoints(now);
    const hidden = this.hiddenAliases();
    const points: PointSnapshot[] = [...this.latest.values()].filter(p => !hidden.has(p.id)).map(p => {
      // 断链时整体降级：保留最后值但标记离线，避免界面闪空；整机停报则整组提前判离线
      const online = this.isOnline(p.id, p, now);
      const hasValue = Number.isFinite(p.fieldV);
      const doStatus = this.fanStatusFromDo(p.id);
      const fanConfigured = doStatus != null;
      const derived: FanStatus = !online || !hasValue ? 'fault' : grade(p.fieldV, this.levelsOf(p.id)) > 0 ? 'run' : 'stop';
      // 真实 DO 状态优先；未绑定风机（无 DO 状态）显示「未配置」，不按电压派生
      const fanStatus = !fanConfigured ? 'unconfigured' : doStatus ?? derived;
      const fanLabel = fanStatus === 'unconfigured' ? '未配置' : p.fanLabel || (fanStatus === 'run' ? '运行' : fanStatus === 'fault' ? '停机' : '待机');
      return { ...p, online, fanStatus, fanConfigured, fanLabel };
    });
    return {
      points,
      // 每个点位一条最新读数；按首次出现的稳定顺序返回，不随最新报文重排
      readings: [...this.readings.values()]
        .filter(r => !(r.pointId && hidden.has(r.pointId))).slice(0, 12),
      offlineEvents: this.offlineEvents.slice(0, 12),
      overview: {
        networkStatus: this.connected ? '监测网络运行正常' : 'MQTT 连接中断，正在重连',
      },
      fanStatusAuthoritative: true,
    };
  }

  /**
   * 写一条历史采样（真实报文与模拟点位共用同一环形缓冲）。
   * 缓冲按点位分桶、有上限 MQTT_HISTORY_MAX，超了从最旧的丢。
   */
  recordHistory(pointId: string, row: HistoryRow): void {
    if (!pointId || !Number.isFinite(row.v)) return;
    const arr = this.history.get(pointId) ?? [];
    arr.push(row);
    if (arr.length > env.MQTT_HISTORY_MAX) arr.splice(0, arr.length - env.MQTT_HISTORY_MAX);
    this.history.set(pointId, arr);
  }

  /** 历史回放：读自进程内环形缓冲（第三方 MQTT 无落库），重启清空 */
  async fetchHistory(q: HistoryQuery): Promise<HistoryRow[]> {
    const arr = this.history.get(q.pointId) ?? [];
    const from = parseBizTime(q.from);
    const to = parseBizTime(q.to);
    const rows = arr.filter(r => {
      const t = Date.parse(r.t);
      if (!Number.isFinite(t)) return false;
      if (Number.isFinite(from) && t < from) return false;
      if (Number.isFinite(to) && t > to) return false;
      return true;
    });
    return rows.slice(-Math.max(1, q.limit)).map(r => ({ ...r, level: grade(r.v, this.levelsOf(q.pointId)) }));
  }

  /** 工艺参数：MQTT 协议无参数接口，权威源是本机 DATA_DIR 的 JSON（见 loadParams/persistParams） */
  async fetchParams(): Promise<UpstreamParams> {
    return structuredClone(this.params);
  }

  async saveParams(p: UpstreamParams): Promise<ParamsWriteResult> {
    this.params = structuredClone(p);
    // 配置页里手填的通道 ID / 风机点位若没带 machineId 前缀，落盘前统一补齐，
    // 否则阈值绑定、风机控制会找不到点位（多采集程序接入后前缀是必需的）
    if (this.migratePointKeys(this.params)) {
      logger.info('mqtt_params_pointkey_normalized', { file: this.paramsFile, machineId: env.MQTT_MACHINE_ID });
    }
    this.persistParams(this.params);
    logger.info('mqtt_params_saved', {
      file: this.paramsFile, version: p.version, links: p.links.length, fans: p.fans.length,
    });
    return { accepted: true, message: `参数已保存至本机 DATA_DIR（v${p.version}）` };
  }

  /**
   * 风机控制：发布 analogIoWrite，等设备回 analogIoWriteRet（协议约定见 docs/风机DO写命令协议-v1.md）。
   *
   * 三种结果都不含糊：
   *   收到 success=true      → accepted，业务层记录审计并让大屏乐观切状态（随后被 AnalogIoState 校正）
   *   收到 success=false     → accepted=false，把设备给的 error 原样带出去
   *   超时（默认 3s）无回执 → accepted=false，明确写「网关可能未实现该命令」，不假装成功
   */
  async sendCommand(pointId: string, command: FanCommand, relay: RelayConfig): Promise<CommandResult> {
    if (!this.client || !this.connected) {
      return { accepted: false, message: 'MQTT 未连接，风机控制命令未下发' };
    }
    if (!relay.host) {
      return { accepted: false, message: `点位 ${pointId} 未配置串口服务器 IP，无法下发 DO 写命令` };
    }

    // reverseDirection 在这里消费：风机接常闭触点时，"开"对应断开帧
    const action = coilAction(command, relay);
    const value = action === 'close';
    const requestId = `req-fan-${pointId}-${Date.now().toString(36)}-${++this.seq}`;
    const frame: AnyObj = {
      msgType: env.MQTT_CMD_WRITE_MSGTYPE,
      machineId: env.MQTT_MACHINE_ID,
      requestId,
      datetime: new Date().toISOString(),
      data: [{
        ip: relay.host,
        port: relay.port,
        slaveId: relay.slaveId,
        channel: relay.doChannel,
        value,
        action,
      }],
    };

    const ack = await this.publishAndWaitAck(requestId, frame);
    const doState = value ? '闭合' : '断开';
    const target = `DO${relay.doChannel}（${relay.host}:${relay.port} 从站 ${relay.slaveId}）`;

    if (!ack) {
      logger.warn('mqtt_command_timeout', {
        pointId, command, requestId, channel: relay.doChannel, value, timeoutMs: env.MQTT_COMMAND_TIMEOUT_MS,
        hint: '已发布 analogIoWrite 但未收到 analogIoWriteRet，网关可能未实现该命令',
      });
      return {
        accepted: false,
        message: `已发布 ${target} ${doState} 命令，但 ${env.MQTT_COMMAND_TIMEOUT_MS}ms 内未收到 analogIoWriteRet 回执；`
          + '设备状态仍以 DO 回传为准，请确认网关已实现该命令（docs/风机DO写命令协议-v1.md）',
      };
    }

    if (ack.success === false) {
      const error = str(ack.error, '') || '未说明原因';
      logger.warn('mqtt_command_rejected', { pointId, command, requestId, error });
      return { accepted: false, message: `设备拒绝 ${target} ${doState}：${error}` };
    }

    logger.info('mqtt_command_accepted', { pointId, command, requestId, target, value });
    return { accepted: true, message: `已下发 ${target} ${doState}，设备已回执` };
  }

  /** 发布并等待同 requestId 的回执；超时返回 null（定时器 unref，不拖住进程退出） */
  private publishAndWaitAck(requestId: string, frame: AnyObj): Promise<AnyObj | null> {
    return new Promise<AnyObj | null>(resolve => {
      const done = (ack: AnyObj | null): void => {
        clearTimeout(timer);
        this.pendingAcks.delete(requestId);
        resolve(ack);
      };
      const timer = setTimeout(() => done(null), env.MQTT_COMMAND_TIMEOUT_MS);
      timer.unref?.();
      this.pendingAcks.set(requestId, ack => done(ack));
      this.publish(frame);
    });
  }

  private resolveAck(m: AnyObj): void {
    const requestId = str(m.requestId, '');
    const cb = requestId ? this.pendingAcks.get(requestId) : undefined;
    if (!cb) {
      logger.warn('mqtt_ack_unmatched', { requestId, hint: '收到未匹配到本地请求的 analogIoWriteRet' });
      return;
    }
    cb(m);
  }

  /**
   * 现场联调诊断（/api/v1/ready 的 upstreamDetail）：
   * 一条 curl 就能回答「Broker 通没通、报文有没有进来、设备在不在线、绑定关系有没有拿到」。
   */
  diagnostics(): UpstreamDiagnostics {
    const now = Date.now();
    let online = 0;
    for (const p of this.latest.values()) {
      if (this.isOnline(p.id, p, now)) online++;
    }
    const ioDevices = [...this.ioStates.values()].map(io => ({
      ip: io.ip, port: io.port, connected: io.connected,
      ageMs: now - io.ts, do: io.do,
    }));
    return {
      // 抹掉账号口令，避免诊断接口把 Broker 凭据吐出来
      broker: (env.MQTT_URL ?? '').replace(/\/\/[^@/]*@/, '//***@'),
      connected: this.connected,
      messageCounts: Object.fromEntries(this.messageCounts),
      lastMessageAt: this.lastMessageAt ? new Date(this.lastMessageAt).toISOString() : null,
      lastMessageAgoMs: this.lastMessageAt ? now - this.lastMessageAt : null,
      sensors: { total: this.latest.size, online, offline: this.latest.size - online },
      ioDevices,
      bindingChannels: [...this.bindings.values()].reduce((n, list) => n + list.length, 0),
      // 设备实际采集速度（由 SensorData 到达节奏实测，不是本地轮询间隔）
      sample: this.sampleStats(),
    };
  }

  /**
   * 实时拓扑（挂在快照 topology，每轮 SnapshotService.refresh 调一次）：
   * 完全由网关实时报文推导（sensorConfigRet / SensorData / SensorStat / analogIoBindingsRet / AnalogIoState），
   * 不读 mqtt-params.json 里的演示配置，保证「链路配置 / 厂区管理 / 继电器连接」与现场一致。
   */
  liveTopology(): LiveTopology {
    const now = Date.now();

    // sensorNumber → 绑定详情（DO 通道 + 设备侧维护的启停阈值，都要带给前端展示）
    const bindingBySensor = new Map<string, { key: string; channel: number; start: number | null; stop: number | null; mode: string | null }>();
    for (const [key, list] of this.bindings) {
      for (const b of list) {
        bindingBySensor.set(b.sensorNumber, {
          key, channel: b.channel,
          start: b.threshold ?? null,
          stop: b.stopThreshold ?? null,
          mode: b.thresholdMode ?? null,
        });
      }
    }

    const ids = new Set<string>([...this.configuredSensors, ...this.meta.keys(), ...this.latest.keys()]);
    // 同一 ip:port + 同一从站 + 同名 = 同一台设备：只展示最新编号，旧编号不再占行、不再把总数算多
    const hiddenIds = this.hiddenAliases();
    const sensors: LiveSensor[] = [];
    for (const id of ids) {
      if (hiddenIds.has(id)) continue;
      const meta = this.meta.get(id);
      const p = this.latest.get(id);
      const last = this.lastSeen.get(id) ?? null;
      const ageMs = last === null ? null : now - last;
      // 绑定关系用设备原始编号；点位键带 machineId 前缀，所以回退到 rawNumber 比对
      const bind = bindingBySensor.get(meta?.rawNumber ?? id) ?? null;
      sensors.push({
        id,
        sensorNumber: meta?.rawNumber ?? id,
        name: p?.name ?? meta?.name ?? id,
        addr: meta?.addr ?? null,
        lineId: meta?.lineId ?? p?.area ?? '',
        deviceType: meta?.deviceType ?? '',
        ip: meta?.ip ?? '',
        port: meta?.port ?? null,
        configured: this.configuredSensors.has(id),
        online: this.isOnline(id, p, now),
        valueV: p ? p.fieldV : null,
        ageMs,
        doChannel: bind?.channel ?? null,
        ioDevice: bind?.key ?? null,
        // 设备上报的启停阈值与来源：只有设备真的报了才带出来（否则 null，界面显示「--」）
        fanStartV: bind?.start ?? null,
        fanStopV: bind?.stop ?? null,
        fanThresholdMode: bind?.mode ?? null,
        // 上位机逐传感器上报的三级报警阈值（alarmLevels）：报了才带出来，没报留 null 由网页回落到全局阈值
        alarmLevels: this.pointLevels.get(id) ?? null,
      });
    }
    sensors.sort((a, b) =>
      (a.ip + a.lineId + String(a.addr ?? '').padStart(4, '0')).localeCompare(b.ip + b.lineId + String(b.addr ?? '').padStart(4, '0')));

    // 链路：按传感器所在串口服务器 ip:port 分组
    const linkMap = new Map<string, LiveLink>();
    for (const s of sensors) {
      const host = s.ip;
      const port = s.port;
      const linkId = host ? `${host}:${port ?? ''}` : '未识别链路';
      let link = linkMap.get(linkId);
      if (!link) {
        link = { linkId, host, port, total: 0, online: 0, sensors: [] };
        linkMap.set(linkId, link);
      }
      link.sensors.push(s);
      link.total++;
      if (s.online) link.online++;
    }

    // 厂区：按 lineId 聚合
    const areaMap = new Map<string, LiveArea>();
    for (const s of sensors) {
      const code = s.lineId || '未分区';
      let a = areaMap.get(code);
      if (!a) { a = { code, total: 0, online: 0 }; areaMap.set(code, a); }
      a.total++;
      if (s.online) a.online++;
    }

    // 继电器 / 模拟 IO：实时状态、绑定关系和设备参数的并集
    const ioKeys = new Set<string>([
      ...this.ioStates.keys(),
      ...this.bindings.keys(),
      ...this.ioMeta.keys(),
    ]);
    const ioDevices: LiveIoDevice[] = [];
    for (const key of ioKeys) {
      const io = this.ioStates.get(key);
      const meta = this.ioMeta.get(key);
      const sep = key.lastIndexOf(':');
      const ip = io?.ip ?? key.slice(0, sep);
      const port = io?.port ?? (Number(key.slice(sep + 1)) || 0);
      const ageMs = io ? now - io.ts : null;
      const list = this.bindings.get(key) ?? [];
      const liveBindings = [...list].sort((a, b) => a.channel - b.channel);
      ioDevices.push({
        ip,
        port,
        connected: io ? io.connected : false,
        ageMs,
        stale: ageMs === null || ageMs > env.MQTT_IO_STALE_MS,
        do: io ? io.do : [false, false, false, false],
        bindings: liveBindings,
        ...(meta ?? {}),
      });
    }
    ioDevices.sort((a, b) => a.ip.localeCompare(b.ip) || a.port - b.port);

    return {
      ts: new Date(now).toISOString(),
      links: [...linkMap.values()],
      areas: [...areaMap.values()],
      ioDevices,
    };
  }

  /** 链路探测（只读）：MQTT 在线 + 该点位有近期 SensorData + IO 设备帧未过期，近似判断链路通畅 */
  async testRelay(relay: RelayConfig): Promise<RelayProbeResult> {
    if (!this.connected) return { reachable: false, message: 'MQTT 未连接，无法探测链路' };
    const io = [...this.ioStates.values()].find(s => (relay.host ? s.ip === relay.host : true));
    if (!io) {
      return { reachable: this.latest.size > 0, message: `MQTT 在线；未收到 ${relay.host || '任意 IP'} 的 AnalogIoState，无法确认串口服务器状态` };
    }
    const age = Date.now() - io.ts;
    if (age > env.MQTT_IO_STALE_MS) return { reachable: false, message: `IO 状态帧已 ${Math.round(age / 1000)}s 未更新` };
    return {
      reachable: io.connected,
      message: io.connected
        ? `MQTT 在线 · ${io.ip}:${io.port} 已连接（DO${relay.doChannel}=${io.do[relay.doChannel - 1] ? '开' : '关'}，未下发任何控制）`
        : `MQTT 在线但 ${io.ip}:${io.port} 设备未连接`,
    };
  }

  /** 进程退出前断开长连接（index.ts 的 shutdown 调用） */
  async close(): Promise<void> {
    if (this.bindingsTimer) clearInterval(this.bindingsTimer);
    this.bindingsTimer = undefined;
    // 未等到回执的命令在退出时一并收尾，避免调用方永久 pending
    for (const cb of [...this.pendingAcks.values()]) cb({ success: false, error: '服务退出，命令未确认' });
    this.pendingAcks.clear();
    const c = this.client;
    this.client = null;
    if (!c) return;
    await new Promise<void>(resolve => c.end(false, {}, () => resolve()));
    logger.info('mqtt_closed');
  }
}
