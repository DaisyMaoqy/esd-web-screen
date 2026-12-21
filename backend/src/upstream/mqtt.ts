import mqtt from 'mqtt';
import type { MqttClient } from 'mqtt';
import { env } from '../config/env.js';
import { defaultUpstreamParams } from '../db/store.js';
import { logger } from '../shared/logger.js';
import type {
  AlarmLevel, FanStatus, HistoryRow, LevelConfig, OfflineEvent, PointSnapshot,
  Reading, RelayConfig, UpstreamParams, UpstreamSnapshot,
} from '../shared/types.js';
import type {
  CommandResult, FanCommand, HistoryQuery, ParamsWriteResult, RelayProbeResult, UpstreamClient,
} from './UpstreamClient.js';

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
 * 命令主题（默认 esd/sensor/command）用于发布 analogIoBindingsGet / sensorConfigGet。
 *
 * 风机控制的硬阻塞：第三方协议里没有「写 DO」命令，设备端虽支持但 msgType 与 payload 未提供，
 * 所以 sendCommand 现在一律返回 accepted=false 并给出明确原因，等协议确认后只改这一个方法。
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
  /** SensorStat 最近状态：key = sensorNumber */
  private statState = new Map<string, { code: number; name: string; at: number }>();

  /** 模拟 IO 最新状态：key = `${ip}:${port}` */
  private ioStates = new Map<string, IoState>();
  /** DO 绑定关系：key = `${ip}:${port}`，channel(1~4) → sensorNumber */
  private bindings = new Map<string, Map<number, string>>();

  private readings: Reading[] = [];
  private history = new Map<string, HistoryRow[]>();
  private offlineEvents: OfflineEvent[] = [];

  private params: UpstreamParams = defaultUpstreamParams();
  private bindingsTimer?: NodeJS.Timeout;
  private seq = 0;

  constructor() {
    const url = env.MQTT_URL;
    if (!url) throw new Error('UPSTREAM_MODE=mqtt 但 MQTT_URL 未配置');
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

  /* ===================== 报文入口 ===================== */

  private onPayload(payload: Buffer): void {
    let msg: AnyObj;
    try {
      msg = obj(JSON.parse(payload.toString('utf8')));
    } catch {
      logger.warn('mqtt_payload_not_json', { bytes: payload.length });
      return;
    }
    const type = str(msg.msgType, '');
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

    // 实时表格：最新一条在最前，保留有限条数（SnapshotService 还会再取前 12 条）
    this.readings.unshift({
      id: `${sensorNumber}-${now}-${++this.seq}`,
      area: point.area,
      point: name,
      valueV: point.fieldV,
      level: 0 as AlarmLevel,
      temperature: point.temperature === null ? '--' : `${point.temperature.toFixed(1)}℃`,
      humidity: point.humidity === null ? '--' : `${point.humidity.toFixed(1)}%`,
      time: hhmmss(new Date(now)),
    });
    if (this.readings.length > 60) this.readings.length = 60;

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
    const next = new Map<string, Map<number, string>>();
    for (const d of devices) {
      const ip = str(d.ip, '');
      const port = num(d.port, 0);
      if (!ip) continue;
      const map = new Map<number, string>();
      for (const b of asArray(d.bindings)) {
        const channel = num(b.channel, 0);
        const sensorNumber = str(b.sensorNumber, '');
        if (channel >= 1 && channel <= 4 && sensorNumber) map.set(channel, sensorNumber);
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
      });
    }
    logger.info('mqtt_sensor_config_ready', { count: Object.keys(sensors).length });
  }

  /* ===================== 风机真实状态 ===================== */

  /** 由 AnalogIoState + 绑定关系推出真实工况；映射缺失/帧过期返回 undefined（由调用方回落派生） */
  private fanStatusFromDo(sensorNumber: string): FanStatus | undefined {
    let target: { key: string; channel: number } | null = null;
    for (const [key, map] of this.bindings) {
      for (const [channel, sn] of map) if (sn === sensorNumber) { target = { key, channel }; break; }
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
      readings: this.readings.slice(0, 12),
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

  /** 工艺参数：第三方 MQTT 协议无参数接口，内存维护一份（以默认种子起步），写操作即时生效 */
  async fetchParams(): Promise<UpstreamParams> {
    return structuredClone(this.params);
  }

  async saveParams(p: UpstreamParams): Promise<ParamsWriteResult> {
    this.params = structuredClone(p);
    logger.info('mqtt_params_saved_in_memory', {
      version: p.version, links: p.links.length, fans: p.fans.length,
      hint: 'MQTT 协议无参数接口，参数仅存活于进程内存，重启回落默认种子',
    });
    return { accepted: true, message: `参数已保存（MQTT 模式为进程内存，v${p.version}）` };
  }

  /**
   * 风机控制：第三方协议里没有写 DO 的命令，msgType/payload 尚未提供。
   * 协议确认后只需在这里组装并 publish 到 env.MQTT_TOPIC_COMMAND，其余业务层无需改动。
   */
  async sendCommand(pointId: string, command: FanCommand, relay: RelayConfig): Promise<CommandResult> {
    logger.warn('mqtt_command_blocked', {
      pointId, command, doChannel: relay.doChannel,
      reason: 'third-party DO write command not provided',
    });
    return {
      accepted: false,
      message: '第三方尚未提供 DO 写命令格式（msgType / payload），风机控制暂不可用；请先完成协议确认',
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
    const c = this.client;
    this.client = null;
    if (!c) return;
    await new Promise<void>(resolve => c.end(false, {}, () => resolve()));
    logger.info('mqtt_closed');
  }
}
