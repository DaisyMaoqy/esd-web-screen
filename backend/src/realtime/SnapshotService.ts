import type { UpstreamClient } from '../upstream/UpstreamClient.js';
import type { ParamGateway } from '../upstream/ParamGateway.js';
import type { Store } from '../db/store.js';
import type { EventBus } from './EventBus.js';
import type { SnapshotStore } from './SnapshotStore.js';
import type { TrendBuffer } from './TrendBuffer.js';
import { logger } from '../shared/logger.js';
import { env } from '../config/env.js';
import { CadenceController } from './CadenceController.js';
import type { AlarmLevel, FanStatus, LevelConfig, PointSnapshot, ScreenSnapshot } from '../shared/types.js';

const LEVEL_LABEL = ['无', '一级', '二级', '三级'];
/** 风机三态：run=报警运行（变红转动）/ stop=正常待机（不转）/ fault=无值停机（置灰） */
const FAN_LABEL = { run: '运行', stop: '待机', fault: '停机' } as const;

export function gradeByVoltage(v: number, levels: { level1: number; level2: number; level3: number }): AlarmLevel {
  const a = Math.abs(v);
  if (a >= levels.level3) return 3;
  if (a >= levels.level2) return 2;
  if (a >= levels.level1) return 1;
  return 0;
}

/** 服务层：第三方原始数据 → 归一化 → 判级 → 告警生命周期 → 快照广播 */
export class SnapshotService {
  private activeAlarms = new Map<string, string>(); // pointId -> eventId
  private ticking = false;
  /** 采集节奏 → 推送周期（按实测采集间隔自适应，档位带滞回） */
  private readonly cadence = new CadenceController();
  /** 每个点位的等级状态机（滞回 + 连续帧计数），防止单帧尖峰刷告警 */
  private readonly levelState = new Map<string, { level: AlarmLevel; cand: AlarmLevel; frames: number }>();

  /** 告警回差带：降档要跌破下边界 ×(1-5%) 才算，抵消传感器读数的正常波动 */
  private static readonly HYST = 0.05;
  /** 换档需要连续成立的帧数：500ms 档约 1.5s，既能滤毛刺又不至于迟钝 */
  private static readonly MIN_FRAMES = 3;

  /** 当前推送周期（Poller 据此重挂定时器；mock/http 拉模式没有实测值 → 回落 env 轮询间隔） */
  get pushIntervalMs(): number {
    return this.cadence.hasSample ? this.cadence.intervalMs : env.UPSTREAM_POLL_INTERVAL_MS;
  }

  constructor(
    private readonly upstream: UpstreamClient,
    private readonly store: Store,
    private readonly snapshots: SnapshotStore,
    private readonly bus: EventBus,
    private readonly params: ParamGateway,
    private readonly trend: TrendBuffer,
  ) {}

  /**
   * 带滞回与最短持续的判级（告警滞回）：
   * - 升档：按严格阈值立即成为候选（不延迟发现告警）；
   * - 降档：阈值整体下压 5%，只有确实跌破下边界才成为候选（不会被阈值附近的抖动反复拉进拉出）；
   * - 候选必须连续 MIN_FRAMES 帧成立才真正切换，单帧毛刺不会产生告警事件、也不会让红卡闪一下。
   */
  private stableLevel(id: string, v: number, levels: LevelConfig): AlarmLevel {
    let st = this.levelState.get(id);
    // 首次见到该点位：从 0 级起步，同样要走连续帧确认，避免重启瞬间的单帧尖峰直接弹告警
    if (!st) {
      st = { level: 0, cand: 0, frames: 0 };
      this.levelState.set(id, st);
    }
    const prevLevel: AlarmLevel = st.level;
    const raw = gradeByVoltage(v, levels);
    let cand: AlarmLevel;
    if (raw >= prevLevel) {
      cand = raw; // 升档/持平：严格阈值
    } else {
      const soft: LevelConfig = {
        level1: levels.level1 * (1 - SnapshotService.HYST),
        level2: levels.level2 * (1 - SnapshotService.HYST),
        level3: levels.level3 * (1 - SnapshotService.HYST),
      };
      cand = Math.min(prevLevel, gradeByVoltage(v, soft)) as AlarmLevel;
    }
    if (cand === st.level) {
      st.cand = cand;
      st.frames = 0;
      return st.level;
    }
    if (cand !== st.cand) {
      st.cand = cand;
      st.frames = 1;
      return st.level;
    }
    st.frames += 1;
    if (st.frames >= SnapshotService.MIN_FRAMES) {
      st.level = cand;
      st.frames = 0;
      logger.info('point_level_changed', { pointId: id, from: prevLevel, to: cand, valueV: Number(v.toFixed(2)) });
    }
    return st.level;
  }

  async refresh(): Promise<ScreenSnapshot | null> {
    if (this.ticking) return this.snapshots.get();
    this.ticking = true;
    try {
      // 传感器数据来自第三方快照接口；阈值参数来自第三方参数接口（读透网关）
      const [raw, doc] = await Promise.all([
        this.upstream.fetchSnapshot(),
        this.params.get(),
      ]);
      const cfg = doc.global;
      // 通道独立阈值覆盖全局阈值：deviceId 与第三方点位 id 对齐（同桌面工具 levelsFor）
      const channelLevels = new Map<string, LevelConfig>();
      for (const l of doc.links) {
        for (const s of l.slaves) if (s.levels) channelLevels.set(s.deviceId, s.levels);
      }
      /**
       * 模拟模式（演示用）：链路勾了「模拟模式」且从站填了「模拟电压」时，
       * 用该值顶替大屏显示的实时值——第三方采集照常跑，只是屏幕上换成能看效果的数值。
       * 键同时收 deviceId 和其后的设备编号，配置里写 `machine-001:W03Z-GZ` 或只写 `W03Z-GZ` 都能命中。
       */
      const mockV = new Map<string, number>();
      const topology = this.upstream.liveTopology?.() ?? null;
      /** (串口服务器 host:port + 从站地址) → 实时点位主键：配置 deviceId 没对齐时的兜底匹配 */
      const addrKey = new Map<string, string>();
      for (const l of topology?.links ?? []) {
        for (const s of l.sensors) {
          if (s.addr == null) continue;
          addrKey.set(`${l.host}:${l.port}:${s.addr}`, s.id);
        }
      }
      for (const l of doc.links) {
        if (!l.mock) continue;
        for (const s of l.slaves) {
          if (s.mockV == null || !Number.isFinite(s.mockV)) continue;
          mockV.set(s.deviceId, s.mockV);
          const tail = s.deviceId.split(':').pop();
          if (tail) mockV.set(tail, s.mockV);
          // 现场常见情况：配置里的 deviceId 还是 ESD-01/P01 占位，没跟第三方点位主键对齐，
          // 此时按「同一条串口链路 + 同一从站地址」认到实际点位，模拟值照样能看出效果。
          const byAddr = addrKey.get(`${l.host}:${l.port}:${s.slave}`);
          if (byAddr) {
            mockV.set(byAddr, s.mockV);
            const addrTail = byAddr.split(':').pop();
            if (addrTail) mockV.set(addrTail, s.mockV);
          }
        }
      }
      const points: PointSnapshot[] = raw.points.map(p => {
        // 模拟模式：链路勾了「模拟模式」且从站填了模拟电压时，用该值顶替真实采集值（演示/预览用，不写回第三方）
        const simV = mockV.get(p.id) ?? mockV.get(p.code);
        const sim = simV != null;
        const fieldV = sim ? simV : p.fieldV;
        const online = sim ? true : p.online;
        // 滞回 + 连续帧确认：阈值附近来回抖不会反复刷告警（详见 stableLevel）
        const level = this.stableLevel(p.id, fieldV, channelLevels.get(p.id) ?? cfg.levels);
        // 风机工况默认按静电压派生：无值/离线→停机置灰；报警→运行变红转动；正常→待机不转
        const noValue = !online || fieldV == null || !Number.isFinite(fieldV);
        const derived: FanStatus = noValue ? 'fault' : level > 0 ? 'run' : 'stop';
        // MQTT 模式：设备回传的真实 DO 状态是权威值，不能被电压派生覆盖（否则手动/自动控制的闭环显示不出来）
        const fanStatus: FanStatus = raw.fanStatusAuthoritative && !sim ? p.fanStatus : derived;
        return {
          ...p,
          fieldV: sim ? simV : p.fieldV,
          online,
          ...(sim ? { simulated: true } : {}),
          level,
          levelLabel: LEVEL_LABEL[level],
          fanStatus,
          fanLabel: FAN_LABEL[fanStatus],
        };
      });
      // readings 只带显示名（非 deviceId），可能重名；按名索引判级所用的阈值配置，
      // 同名却解析出不同阈值者标记为歧义（null），读数回落全局，避免误染同名通道。
      const levelsByName = new Map<string, LevelConfig | null>();
      for (const p of points) {
        const lv = channelLevels.get(p.id) ?? cfg.levels;
        const prev = levelsByName.get(p.name);
        if (prev === null) continue;
        if (prev === undefined) { levelsByName.set(p.name, lv); continue; }
        if (prev.level1 !== lv.level1 || prev.level2 !== lv.level2 || prev.level3 !== lv.level3) {
          levelsByName.set(p.name, null);
        }
      }
      const ts = new Date().toISOString();
      // 采集节奏：按实测最快传感器间隔决定本帧推送周期（档位带滞回，避免抖动）
      const sample = this.upstream.diagnostics?.().sample;
      const pushMs = this.cadence.update(sample?.minIntervalMs ?? null, points.length);
      // 点位详情的实时趋势与统计：仅内存缓存第三方快照，不落库、不形成第二数据源
      this.trend.append(points, ts);
      this.trend.prune(points.map(p => p.id));
      // 等级状态机随点位增删回收，避免长时间运行时对已下线点位残留状态
      if (this.levelState.size > points.length + 32) {
        const keep = new Set(points.map(p => p.id));
        for (const key of this.levelState.keys()) if (!keep.has(key)) this.levelState.delete(key);
      }
      await this.applyAlarmLifecycle(points, ts);
      // 左列 KPI 与桌面工具 kpi.js 同口径：由本轮第三方快照点位 + 内存趋势缓存派生
      const onlinePoints = points.filter(p => p.online).length;
      const offlinePoints = points.length - onlinePoints;
      const normalPoints = points.filter(p => p.online && p.level === 0).length;
      const lv = [0, 0, 0, 0];
      for (const p of points) lv[p.level]++;
      let peakV = this.trend.peakAbs(120_000, pushMs);
      for (const p of points) if (p.online) peakV = Math.max(peakV, Math.abs(p.fieldV));
      const snapshot: ScreenSnapshot = {
        ts,
        overview: {
          ...raw.overview,
          onlinePoints,
          offlinePoints,
          totalPoints: points.length,
          onlineRate: points.length > 0 ? (onlinePoints * 100) / points.length : 0,
          normalRate: onlinePoints > 0 ? (normalPoints * 100) / onlinePoints : 0,
          level1: lv[1], level2: lv[2], level3: lv[3],
          // 峰值向上取整：四舍五入可能得到比真实采样更小的整数，与「峰值≥当前最大|静电压|」矛盾
          peakV: Math.ceil(peakV),
          pending: raw.overview?.pending ?? points.filter(p => p.level >= 2 || p.fanStatus === 'fault').length,
          refreshSeconds: Math.round(pushMs / 1000),
          networkStatus: raw.overview?.networkStatus ?? '监测网络运行正常',
          // 设备采集速度：来自 MQTT 适配器对 SensorData 到达节奏的实测（多采集程序时给区间）
          dataIntervalMs: sample?.intervalMs ?? null,
          dataIntervalMaxMs: sample?.maxIntervalMs ?? null,
          cadenceSources: sample?.machines?.length ?? 0,
          // 大屏推送周期（自适应）：前端按它做合并渲染，避免写死
          pushIntervalMs: pushMs,
        },
        points,
        // 与卡片/点位详情同源判级：readings.point 是点位显示名（非 deviceId）。
        // 按显示名索引独立阈值；同名点位配了不同阈值视为歧义，回落全局阈值，
        // 避免把某通道的独立阈值误染到同名但走全局阈值的读数行。
        readings: raw.readings.slice(0, 12).map(r => {
          // 模拟模式同样作用到表格行：按点位主键命中就用模拟值
          const simV = mockV.get(r.pointId ?? '');
          const valueV = simV ?? r.valueV;
          return {
            ...r,
            valueV,
            ...(simV != null ? { simulated: true } : {}),
            level: gradeByVoltage(valueV, levelsByName.get(r.point) ?? cfg.levels),
          };
        }),
        offlineEvents: raw.offlineEvents.slice(0, 12),
        legend: cfg.levels,
        broadcastText: this.broadcastText(points),
        topology: topology ?? undefined,
      };
      this.snapshots.set(snapshot);
      this.bus.broadcast('snapshot', snapshot);
      return snapshot;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.snapshots.fail(msg);
      logger.error('upstream_poll_failed', { message: msg });
      this.bus.broadcast('upstream_error', { message: '数据源暂不可用，显示最近一次快照', ts: new Date().toISOString() });
      return this.snapshots.get();
    } finally {
      this.ticking = false;
    }
  }

  private broadcastText(points: PointSnapshot[]): string {
    const worst = [...points].sort((a, b) => b.level - a.level)[0];
    if (!worst || worst.level === 0) return '实时播报：全部点位正常';
    return `实时播报：${worst.area} · ${worst.name} ${LEVEL_LABEL[worst.level]}预警（${worst.level === 3 ? '红色' : worst.level === 2 ? '橙色' : '黄色'}）`;
  }

  /**
   * 告警事件只看「等级穿越 0」：0→≥1 开事件、回 0 关事件。
   * 抖动已经在 stableLevel 里被滞回 + 连续帧挡住，所以这里不会被单帧尖峰刷出记录。
   */
  private async applyAlarmLifecycle(points: PointSnapshot[], ts: string): Promise<void> {
    for (const p of points) {
      const active = this.activeAlarms.get(p.id);
      if (p.level > 0 && !active) {
        const id = `ALM-${p.id}-${Date.now()}`;
        this.activeAlarms.set(p.id, id);
        await this.store.insertAlarmEvent({
          id, pointId: p.id, area: p.area, level: p.level, peakV: p.fieldV,
          startTime: ts, endTime: null, status: 'active',
        });
        this.bus.broadcast('alarm', { pointId: p.id, level: p.level, valueV: p.fieldV });
      } else if (p.level === 0 && active) {
        this.activeAlarms.delete(p.id);
        await this.store.closeAlarmEvents(p.id, ts);
      }
    }
  }

  /** 控制成功后立即乐观更新并广播，下一次轮询以第三方数据校正 */
  applyFanStatus(pointId: string, fanStatus: 'run' | 'stop'): void {
    const s = this.snapshots.get();
    if (!s) return;
    const points = s.points.map(p => p.id === pointId
      ? { ...p, fanStatus, fanLabel: FAN_LABEL[fanStatus], updatedAt: new Date().toISOString() }
      : p);
    const next = { ...s, points, ts: new Date().toISOString() };
    this.snapshots.set(next);
    this.bus.broadcast('fan', { pointId, fanStatus });
    this.bus.broadcast('snapshot', next);
  }
}
