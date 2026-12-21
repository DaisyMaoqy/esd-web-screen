import mqtt from 'mqtt';
import type { MqttClient } from 'mqtt';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { env } from '../config/env.js';
import { defaultUpstreamParams } from '../db/store.js';
import { logger } from '../shared/logger.js';
import type {
  AlarmLevel, FanStatus, HistoryRow, LevelConfig, LiveArea, LiveIoBinding, LiveIoDevice, LiveLink,
  LiveSensor, LiveTopology, OfflineEvent, PointSnapshot, Reading, RelayConfig, UpstreamParams, UpstreamSnapshot,
} from '../shared/types.js';
import type {
  CommandResult, FanCommand, HistoryQuery, ParamsWriteResult, RelayProbeResult, UpstreamClient, UpstreamDiagnostics,
} from './UpstreamClient.js';
import { coilAction } from './relayFrame.js';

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

/** SensorStat.state / SensorData.stat 枚举：0 串口断、1 IP 断、2 传感器超时、4 已断开 */
const OFFLINE_CODES = new Set([0, 1, 2, 4]);
const OFFLINE_NAMES = new Set(['ComDisconnect', 'IpDisconnect', 'SensorTimeout', 'Disconnect']);
/** 在线状态：3 Connect / 5 ValidData / 6 ValidDataNoSave */
const ONLINE_CODES = new Set([3, 5, 6]);

const hhmmss = (d: Date): string => d.toLocaleTimeString('zh-CN', { hour12: false });
const isoOf = (v: unknown): string => {
  const s = str(v, '');
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString();
};

/** 与 SnapshotService.gradeByVoltage 同口径（只用于 DO 缺失时给风机一个自洽的回落值） */
function grade(v: number, levels: LevelConfig): AlarmLevel {
  const a = Math.abs(v);
  if (a >= levels.level3) return 3;
  if (a >= levels.level2) return 2;
  if (a >= levels.level1) return 1;
  return 0;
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

  /** 模拟 IO 最新状态：key = `${ip}:${port}` */
  private ioStates = new Map<string, IoState>();
  /** DO 绑定关系：key = `${ip}:${port}`，channel(1~4) → 绑定详情（含传感器编号/名称/阈值） */
  private bindings = new Map<string, Map<number, LiveIoBinding>>();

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
      c.subscribe(env.MQTT_TOPIC_DATA, { qos: env.MQTT_QOS as 0 | 1 | 2 }, err => {
        if (err) logger.error('mqtt_subscribe_failed', { message: err.message });
        else logger.info('mqtt_subscribed', { topic: env.MQTT_TOPIC_DATA, qos: env.MQTT_QOS });
      });
      // 重连后立刻重问绑定关系与传感器配置，避免设备侧改动后大屏长时间用旧映射
      this.requestBindings();
      this.requestSensorConfig();
      if (!this.bindingsTimer) {
        this.bindingsTimer = setInterval(() => this.requestBindings(), env.MQTT_BINDINGS_REFRESH_MS);
        this.bindingsTimer.unref();
      }
    });
    c.on('reconnect', () => logger.warn('mqtt_reconnecting', { afterMs: env.MQTT_RECONNECT_MS }));
    c.on('close', () => {
      if (this.connected) logger.warn('mqtt_connection_closed', { hint: '保留最后一次快照并整体降级为离线，不清空点位' });
      this.connected = false;
    });
    c.on('error', err => logger.error('mqtt_error', { message: err.message }));
    c.on('message', (_topic, payload) => this.onPayload(payload));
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
    this.client.publish(env.MQTT_TOPIC_COMMAND, JSON.stringify(body), { qos: env.MQTT_QOS as 0 | 1 | 2 });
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

  private ingestSensorData(m: AnyObj): void {
    const sensorNumber = str(m.sensorNumber, '');
    if (!sensorNumber) return;
    const now = Date.now();
    const meta = this.meta.get(sensorNumber);
    const name = str(m.name) || meta?.name || sensorNumber;
    const lineId = str(m.lineId) || meta?.lineId || '';
    const unitId = str(m.unitId) || meta?.unitId || '';
    this.meta.set(sensorNumber, {
      name,
      lineId,
      unitId,
      subUnitId: str(m.subUnitId) || meta?.subUnitId || '',
      addr: numOrNull(m.addr) ?? meta?.addr ?? null,
      deviceType: str(m.deviceType) || meta?.deviceType || '',
      ip: str(m.ip) || meta?.ip || '',
      port: numOrNull(m.port) ?? meta?.port ?? null,
    });

    const rawV = num(m[env.MQTT_VOLTAGE_FIELD], NaN);
    const fieldV = Number.isFinite(rawV) ? rawV * env.MQTT_VOLTAGE_SCALE : Number.NaN;
    const statCode = m.stat === undefined || m.stat === null ? null : num(m.stat, -1);
    const statInfo = this.statState.get(sensorNumber);
    const online =
      (statCode === null || !OFFLINE_CODES.has(statCode)) &&
      !(statInfo && OFFLINE_CODES.has(statInfo.code));

    const point: PointSnapshot = {
      id: sensorNumber,
      code: `SENSOR · ${sensorNumber}`,
      area: lineId || unitId || '其他',
      name,
      fieldV: Number.isFinite(fieldV) ? fieldV : 0,
      level: 0,
      levelLabel: '无',
      fanStatus: 'stop',
      fanLabel: '',
      online,
      temperature: numOrNull(m.temp),
      humidity: numOrNull(m.humi),
      updatedAt: isoOf(m.datetime),
    };
    this.latest.set(sensorNumber, point);
    this.lastSeen.set(sensorNumber, now);

    // 实时点位表：同一传感器每帧都覆盖为最新一条（只显示一行），delete+set 让它排到 Map 末尾（最新）
    this.readings.delete(sensorNumber);
    this.readings.set(sensorNumber, {
      id: `${sensorNumber}-${now}-${++this.seq}`,
      area: point.area,
      point: name,
      valueV: point.fieldV,
      level: 0 as AlarmLevel,
      temperature: point.temperature === null ? '--' : `${point.temperature.toFixed(1)}℃`,
      humidity: point.humidity === null ? '--' : `${point.humidity.toFixed(1)}%`,
      time: hhmmss(new Date(now)),
    });
    // 传感器数量上限保护（正常现场远小于此值）
    if (this.readings.size > 200) this.readings.delete(this.readings.keys().next().value as string);

    // 历史回放：第三方不存历史，这里自攒环形缓冲（重启即清）
    if (Number.isFinite(fieldV) && online) {
      const arr = this.history.get(sensorNumber) ?? [];
      arr.push({
        t: point.updatedAt,
        v: point.fieldV,
        level: grade(point.fieldV, this.params.global.levels),
        temperature: point.temperature,
        humidity: point.humidity,
      });
      if (arr.length > env.MQTT_HISTORY_MAX) arr.splice(0, arr.length - env.MQTT_HISTORY_MAX);
      this.history.set(sensorNumber, arr);
    }
  }

  private ingestSensorStat(m: AnyObj): void {
    const sensorNumber = str(m.sensorNumber, '');
    if (!sensorNumber) return;
    const code = num(m.state, -1);
    const name = str(m.stateName, '');
    const offline = OFFLINE_CODES.has(code) || OFFLINE_NAMES.has(name);
    this.statState.set(sensorNumber, { code, name, at: Date.now() });
    if (!offline) return;

    const cur = this.latest.get(sensorNumber);
    if (cur) this.latest.set(sensorNumber, { ...cur, online: false });

    const pointName = cur?.name ?? this.meta.get(sensorNumber)?.name ?? sensorNumber;
    const area = cur?.area ?? this.meta.get(sensorNumber)?.lineId ?? '其他';
    const time = hhmmss(new Date());
    // 同一点位短时间重复上报不重复入表
    const dup = this.offlineEvents.find(e => e.point === pointName && e.status === (name || '离线') && e.time === time);
    if (dup) return;
    this.offlineEvents.unshift({
      id: `O-${sensorNumber}-${Date.now()}`,
      area,
      point: pointName,
      status: name || '离线',
      time,
    });
    if (this.offlineEvents.length > 12) this.offlineEvents.length = 12;
    logger.warn('mqtt_sensor_offline', { sensorNumber, state: code, stateName: name, error: str(m.error) });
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
  }

  private ingestBindings(m: AnyObj): void {
    const devices = asArray(obj(m.data).devices ?? m.devices);
    if (!devices.length) {
      logger.warn('mqtt_bindings_empty', { hint: '第三方未配置模拟 IO 设备，风机工况将回落为电压派生' });
      return;
    }
    const next = new Map<string, Map<number, LiveIoBinding>>();
    for (const d of devices) {
      const ip = str(d.ip, '');
      const port = num(d.port, 0);
      if (!ip) continue;
      const map = new Map<number, LiveIoBinding>();
      for (const b of asArray(d.bindings)) {
        const channel = num(b.channel, 0);
        const sensorNumber = str(b.sensorNumber, '');
        if (channel >= 1 && channel <= 4 && sensorNumber) {
          map.set(channel, {
            channel,
            sensorNumber,
            sensorName: str(b.sensorName, ''),
            threshold: numOrNull(b.threshold),
          });
        }
      }
      next.set(`${ip}:${port}`, map);
    }
    this.bindings = next;
    logger.info('mqtt_bindings_ready', {
      devices: next.size,
      channels: [...next.values()].reduce((n, m) => n + m.size, 0),
    });
  }

  private ingestSensorConfig(m: AnyObj): void {
    const sensors = obj(obj(m.data).sensors ?? m.sensors);
    for (const [key, v] of Object.entries(sensors)) {
      const s = obj(v);
      const sensorNumber = str(s.serialNumber) || key;
      if (!sensorNumber) continue;
      this.meta.set(sensorNumber, {
        name: str(s.name) || this.meta.get(sensorNumber)?.name || sensorNumber,
        lineId: str(s.lineId) || this.meta.get(sensorNumber)?.lineId || '',
        unitId: str(s.unitId) || this.meta.get(sensorNumber)?.unitId || '',
        subUnitId: str(s.subUnitId) || this.meta.get(sensorNumber)?.subUnitId || '',
        addr: numOrNull(s.addr) ?? this.meta.get(sensorNumber)?.addr ?? null,
        deviceType: str(s.deviceType) || this.meta.get(sensorNumber)?.deviceType || '',
        ip: str(s.ip) || this.meta.get(sensorNumber)?.ip || '',
        port: numOrNull(s.port) ?? this.meta.get(sensorNumber)?.port ?? null,
      });
      this.configuredSensors.add(sensorNumber);
    }
    logger.info('mqtt_sensor_config_ready', { count: Object.keys(sensors).length });
  }

  /* ===================== 风机真实状态 ===================== */

  /** 由 AnalogIoState + 绑定关系推出真实工况；映射缺失/帧过期返回 undefined（由调用方回落派生） */
  private fanStatusFromDo(sensorNumber: string): FanStatus | undefined {
    let target: { key: string; channel: number } | null = null;
    for (const [key, map] of this.bindings) {
      for (const [channel, b] of map) if (b.sensorNumber === sensorNumber) { target = { key, channel }; break; }
      if (target) break;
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
      return structuredClone(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('mqtt_params_load_failed', { file: this.paramsFile, message: msg, hint: '已回落默认种子，修改配置后会自动覆盖该文件' });
      return defaultUpstreamParams();
    }
  }

  /** 原子写：先写 .tmp 再 rename，避免断电/并发下留下半截 JSON 把下次启动带崩 */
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

  async fetchSnapshot(): Promise<UpstreamSnapshot> {
    const now = Date.now();
    const levels = this.params.global.levels;
    const points: PointSnapshot[] = [...this.latest.values()].map(p => {
      const seen = this.lastSeen.get(p.id) ?? 0;
      const fresh = now - seen <= env.MQTT_ONLINE_TIMEOUT_MS;
      // 断链时整体降级：保留最后值但标记离线，避免界面闪空
      const online = this.connected && p.online && fresh;
      const hasValue = Number.isFinite(p.fieldV);
      const derived: FanStatus = !online || !hasValue ? 'fault' : grade(p.fieldV, levels) > 0 ? 'run' : 'stop';
      // 真实 DO 状态优先：手动/自动下发后设备回传的工况要能显示出来
      const fanStatus = this.fanStatusFromDo(p.id) ?? derived;
      return { ...p, online, fanStatus };
    });
    return {
      points,
      // 每个点位一条最新读数；Map 末尾最新，倒序后最新的在最前
      readings: [...this.readings.values()].reverse().slice(0, 12),
      offlineEvents: this.offlineEvents.slice(0, 12),
      overview: {
        networkStatus: this.connected ? '监测网络运行正常' : 'MQTT 连接中断，正在重连',
      },
      fanStatusAuthoritative: true,
    };
  }

  /** 历史回放：读自进程内环形缓冲（第三方 MQTT 无落库），重启清空 */
  async fetchHistory(q: HistoryQuery): Promise<HistoryRow[]> {
    const arr = this.history.get(q.pointId) ?? [];
    const from = Date.parse(q.from);
    const to = Date.parse(q.to);
    const rows = arr.filter(r => {
      const t = Date.parse(r.t);
      if (!Number.isFinite(t)) return false;
      if (Number.isFinite(from) && t < from) return false;
      if (Number.isFinite(to) && t > to) return false;
      return true;
    });
    return rows.slice(-Math.max(1, q.limit)).map(r => ({ ...r, level: grade(r.v, this.params.global.levels) }));
  }

  /** 工艺参数：MQTT 协议无参数接口，权威源是本机 DATA_DIR 的 JSON（见 loadParams/persistParams） */
  async fetchParams(): Promise<UpstreamParams> {
    return structuredClone(this.params);
  }

  async saveParams(p: UpstreamParams): Promise<ParamsWriteResult> {
    this.params = structuredClone(p);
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
      const fresh = now - (this.lastSeen.get(p.id) ?? 0) <= env.MQTT_ONLINE_TIMEOUT_MS;
      const stat = this.statState.get(p.id);
      const statOk = !stat || (!OFFLINE_CODES.has(stat.code) && !OFFLINE_NAMES.has(stat.name));
      if (this.connected && p.online && fresh && statOk) online++;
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
      bindingChannels: [...this.bindings.values()].reduce((n, m) => n + m.size, 0),
    };
  }

  /**
   * 实时拓扑（挂在快照 topology，每轮 SnapshotService.refresh 调一次）：
   * 完全由网关实时报文推导（sensorConfigRet / SensorData / SensorStat / analogIoBindingsRet / AnalogIoState），
   * 不读 mqtt-params.json 里的演示配置，保证「链路配置 / 厂区管理 / 继电器连接」与现场一致。
   */
  liveTopology(): LiveTopology {
    const now = Date.now();

    // sensorNumber → 绑定的 DO 通道
    const bindingBySensor = new Map<string, { key: string; channel: number }>();
    for (const [key, map] of this.bindings) {
      for (const b of map.values()) bindingBySensor.set(b.sensorNumber, { key, channel: b.channel });
    }

    const ids = new Set<string>([...this.configuredSensors, ...this.meta.keys(), ...this.latest.keys()]);
    const sensors: LiveSensor[] = [];
    for (const id of ids) {
      const meta = this.meta.get(id);
      const p = this.latest.get(id);
      const last = this.lastSeen.get(id) ?? null;
      const ageMs = last === null ? null : now - last;
      const fresh = ageMs !== null && ageMs <= env.MQTT_ONLINE_TIMEOUT_MS;
      const stat = this.statState.get(id);
      const statOk = !stat || (!OFFLINE_CODES.has(stat.code) && !OFFLINE_NAMES.has(stat.name));
      const bind = bindingBySensor.get(id) ?? null;
      sensors.push({
        id,
        name: p?.name ?? meta?.name ?? id,
        addr: meta?.addr ?? null,
        lineId: meta?.lineId ?? p?.area ?? '',
        deviceType: meta?.deviceType ?? '',
        ip: meta?.ip ?? '',
        port: meta?.port ?? null,
        configured: this.configuredSensors.has(id),
        online: this.connected && Boolean(p?.online) && fresh && statOk,
        valueV: p ? p.fieldV : null,
        ageMs,
        doChannel: bind?.channel ?? null,
        ioDevice: bind?.key ?? null,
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

    // 继电器 / 模拟 IO：ioStates 与 bindings 的并集
    const ioKeys = new Set<string>([...this.ioStates.keys(), ...this.bindings.keys()]);
    const ioDevices: LiveIoDevice[] = [];
    for (const key of ioKeys) {
      const io = this.ioStates.get(key);
      const sep = key.lastIndexOf(':');
      const ip = io?.ip ?? key.slice(0, sep);
      const port = io?.port ?? (Number(key.slice(sep + 1)) || 0);
      const ageMs = io ? now - io.ts : null;
      const map = this.bindings.get(key);
      const list = map ? [...map.values()].sort((a, b) => a.channel - b.channel) : [];
      ioDevices.push({
        ip,
        port,
        connected: io ? io.connected : false,
        ageMs,
        stale: ageMs === null || ageMs > env.MQTT_IO_STALE_MS,
        do: io ? io.do : [false, false, false, false],
        bindings: list,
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
