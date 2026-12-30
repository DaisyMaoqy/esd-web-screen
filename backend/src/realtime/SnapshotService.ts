import type { UpstreamClient } from '../upstream/UpstreamClient.js';
import type { ParamGateway } from '../upstream/ParamGateway.js';
import type { Store, HistorySample } from '../db/store.js';
import type { EventBus } from './EventBus.js';
import type { SnapshotStore } from './SnapshotStore.js';
import type { TrendBuffer } from './TrendBuffer.js';
import { logger } from '../shared/logger.js';
import { clockCN } from '../shared/time.js';
import { env } from '../config/env.js';
import { CadenceController } from './CadenceController.js';
import type { AcqConfigDoc, AlarmLevel, FanStatus, LevelConfig, LevelsSource, PointSnapshot, Reading, ScreenSnapshot } from '../shared/types.js';

const LEVEL_LABEL = ['无', '一级', '二级', '三级'];
/** 风机三态：run=报警运行（变红转动）/ stop=正常待机（不转）/ fault=无值停机（置灰） */
const FAN_LABEL = { run: '运行', stop: '待机', fault: '停机', unconfigured: '未配置' } as const;

/** 模拟模式（演示）生成出来的一条点位：不连设备，值按剧本动，只为看大屏效果 */
interface DemoPoint {
  id: string;
  machineId?: string;
  code: string;
  area: string;
  name: string;
  valueV: number;
  levels: LevelConfig;
  levelsSource: 'channel' | 'global';
}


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
  /** 每个点位的等级状态机（滑窗多数确认 + 强尖峰单帧 override + 降档滞回），防止单帧毛刺刷告警 */
  private readonly levelState = new Map<string, { level: AlarmLevel; history: AlarmLevel[]; cand: AlarmLevel; frames: number }>();

  /** 告警回差带：降档要跌破下边界 ×(1-5%) 才算，抵消传感器读数的正常波动 */
  private static readonly HYST = 0.05;
  /** 降档需要连续成立的帧数（升档走滑窗多数确认，不受此限） */
  private static readonly MIN_FRAMES = 3;
  /** 升档确认滑窗长度（帧）与窗口内越线最少帧数：最近 WINDOW 帧里 ≥ WINDOW_MIN 帧越线即认 */
  private static readonly WINDOW = 3;
  private static readonly WINDOW_MIN = 2;
  /** 强尖峰系数：当前帧 |V| ≥ 所在档阈值 × 此系数时视为强尖峰，单帧即上报，不再等滑窗 */
  private static readonly SPIKE_FACTOR = 1.25;

  /**
   * 模拟模式（演示）剧本：一个 64 秒循环，秒数 → 静电压(V)。
   * 从正常值爬到三级报警、再跌回正常、再走一段负压，让大屏的卡片/KPI/趋势/告警都有东西看。
   */
  private static readonly DEMO_CYCLE_MS = 64_000;
  private static readonly DEMO_KEYS: ReadonlyArray<readonly [number, number]> = [
    [0, 46], [6, 140], [12, 470], [18, 980], [24, 1520],
    [30, 930], [36, 300], [42, 78], [48, -420], [54, -900], [60, -160], [64, 46],
  ];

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

  /** 所在档对应的阈值（1 级→level1，依此类推） */
  private static bandThreshold(grade: AlarmLevel, levels: LevelConfig): number {
    return grade === 3 ? levels.level3 : grade === 2 ? levels.level2 : levels.level1;
  }

  /** 滑窗内达到某档的帧数 ≥ WINDOW_MIN 时，返回该档（取最高）；否则 0 级 */
  private windowLevel(history: AlarmLevel[]): AlarmLevel {
    for (let k = 3 as AlarmLevel; k >= 1; k--) {
      if (history.filter(g => g >= k).length >= SnapshotService.WINDOW_MIN) return k;
    }
    return 0;
  }

  /**
   * 判级防抖（告警滞回）：
   * - 升档：强尖峰（|V| ≥ 所在档阈值 × SPIKE_FACTOR）单帧即上报；其余按最近 WINDOW 帧 ≥ WINDOW_MIN 帧越线的滑窗多数确认；
   * - 降档：阈值整体下压 5% 回差，跌破后连续 MIN_FRAMES 帧才解除（避免阈值附近抖动反复进出告警）；
   * - 单帧弱毛刺（窗口内仅 1 帧越线、幅度也不构成强尖峰）不会产生告警事件、红卡也不会闪一下。
   */
  private stableLevel(id: string, v: number, levels: LevelConfig): AlarmLevel {
    let st = this.levelState.get(id);
    // 首次见到该点位：从 0 级起步，同样要走确认，避免重启瞬间的单帧尖峰直接弹告警
    if (!st) {
      st = { level: 0, history: [], cand: 0, frames: 0 };
      this.levelState.set(id, st);
    }
    const prevLevel: AlarmLevel = st.level;
    const raw = gradeByVoltage(v, levels);
    st.history.push(raw);
    if (st.history.length > SnapshotService.WINDOW) st.history.shift();

    const absV = Math.abs(v);
    const strong = raw > 0 && absV >= SnapshotService.SPIKE_FACTOR * SnapshotService.bandThreshold(raw, levels);
    const windowLvl = this.windowLevel(st.history);

    if (raw >= prevLevel) {
      // 升档/持平：强尖峰单帧即认；否则滑窗多数确认，且不超过当前帧实际达到的档
      const cand = (strong ? raw : Math.min(raw, windowLvl)) as AlarmLevel;
      if (cand > prevLevel) {
        st.level = cand;
        st.cand = cand;
        st.frames = 0;
        logger.info('point_level_changed', { pointId: id, from: prevLevel, to: cand, valueV: Number(v.toFixed(2)) });
      } else {
        st.cand = cand;
        st.frames = 0;
      }
      return st.level;
    }

    // 降档：保留 5% 回差，连续帧确认
    const soft: LevelConfig = {
      level1: levels.level1 * (1 - SnapshotService.HYST),
      level2: levels.level2 * (1 - SnapshotService.HYST),
      level3: levels.level3 * (1 - SnapshotService.HYST),
    };
    const cand = Math.min(prevLevel, gradeByVoltage(v, soft)) as AlarmLevel;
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

  /**
   * 按剧本取某个演示点位当前应显示的电压：每个从站给一个相位偏移，
   * 各点位错峰爬升/回落，避免整屏数字整齐划一地一起跳。
   */
  private demoValueV(seed: number): number {
    const now = Date.now();
    const t = ((now + seed * 7_300) % SnapshotService.DEMO_CYCLE_MS) / 1000; // 秒
    const keys = SnapshotService.DEMO_KEYS;
    let i = 0;
    while (i < keys.length - 2 && keys[i + 1][0] <= t) i++;
    const [t0, v0] = keys[i];
    const [t1, v1] = keys[i + 1];
    const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0 || 1)));
    const smooth = k * k * (3 - 2 * k); // smoothstep：进出段平滑，不像线性斜坡那么假
    // 小幅噪声：读数有毛刺才像真实采样；幅度压在 5V 内，不影响判级
    const noise = Math.sin(now / 470 + seed * 1.7) * 3 + Math.sin(now / 137 + seed * 3.1) * 1.5;
    return Math.round((v0 + (v1 - v0) * smooth + noise) * 10) / 10;
  }

  /**
   * 模拟模式（演示）：链路勾了「模拟模式」后，该链路的每个从站都生成一个大屏点位。
   * 点位只用于展示，不读设备、不写第三方；厂区取点位名称的厂区前缀，设备编号取通道 ID 尾段。
   * 「已停用」的链路一律不生成点位（停用语义优先于模拟模式）。
   */
  private demoPlan(doc: AcqConfigDoc, fallback: LevelConfig): DemoPoint[] {
    const out: DemoPoint[] = [];
    const seen = new Set<string>();
    for (const link of doc.links) {
      if (!link.enabled || !link.mock) continue;
      for (const s of link.slaves) {
        const id = s.deviceId.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const hit = doc.areas.find(a => a.prefix && s.label.startsWith(a.prefix));
        const raw = hit ? s.label.slice(hit.prefix.length) : s.label;
        out.push({
          id,
          machineId: id.includes(':') ? id.split(':')[0] : undefined,
          code: id.split(':').pop() || id,
          area: hit ? hit.prefix.replace(/-+$/, '') : '',
          name: raw.trim() || `S${s.slave}`,
          valueV: this.demoValueV(s.slave + (link.linkId.length % 7) * 13),
          levels: s.levels ?? fallback,
          levelsSource: s.levels ? 'channel' : 'global',
        });
      }
    }
    return out;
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
       * 上位机逐传感器上报的三级阈值（MQTT 模式：我方上位机在 sensorConfigRet / SensorData 里带 alarmLevels）。
       * 优先级最高；第三方上位机不报 → 此表为空，行为与原逻辑一致（链路独立阈值 → 全局阈值）。
       */
      const reportedLevels = new Map<string, LevelConfig>(
        Object.entries(this.upstream.reportedLevels?.() ?? {}),
      );
      const levelsForPoint = (id: string, demo?: DemoPoint): { levels: LevelConfig; source: LevelsSource } => {
        const rep = reportedLevels.get(id);
        if (rep) return { levels: rep, source: 'device' };
        if (demo) return { levels: demo.levels, source: demo.levelsSource };
        const ch = channelLevels.get(id);
        if (ch) return { levels: ch, source: 'channel' };
        return { levels: cfg.levels, source: 'global' };
      };
      /**
       * 模拟模式（演示用）：链路勾了「模拟模式」后，这条链路的每个从站都作为一条「模拟点位」
       * 同步出现在大屏上，值按剧本动态变化（爬升→三级报警→回落→负压），不需要填任何电压、
       * 也不需要真实设备。真实采集照常跑，真实点位不受影响；若某演示点位的主键与真实点位
       * 相同，则用演示值顶替该点位，避免同一点位出两张卡。
       */
      /**
       * 链路「已停用」= 该链路上的点位不再监测：既不进卡片列表，也不计入点位总数 / 在线率 / 分级统计。
       * 判定用从站的 deviceId（与第三方点位主键同一口径），所以对真实点位与模拟点位一起生效；
       * 没挂在任何链路上的点位（例如第三方多推的机器）不受影响。
       */
      const disabledIds = new Set<string>();
      for (const l of doc.links) {
        if (l.enabled) continue;
        for (const s of l.slaves) { const id = s.deviceId.trim(); if (id) disabledIds.add(id); }
      }
      const realPoints = disabledIds.size ? raw.points.filter(p => !disabledIds.has(p.id)) : raw.points;
      const demo = this.demoPlan(doc, cfg.levels);
      const demoById = new Map(demo.map(d => [d.id, d]));
      const topology = this.upstream.liveTopology?.() ?? null;
      const ts = new Date().toISOString();
      // 绑定了风机（DO 继电器）的点位集合：来自网关回包的 DO 绑定关系；未在其中的点位风机显示「未配置」
      const fanBoundIds = new Set<string>();
      for (const link of topology?.links ?? []) {
        for (const s of link.sensors ?? []) {
          if (s.doChannel != null || s.ioDevice != null) fanBoundIds.add(s.id);
        }
      }
      const realIds = new Set(realPoints.map(p => p.id));
      const merged: Array<{ p: PointSnapshot; demo?: DemoPoint }> = realPoints.map(p => ({ p, demo: demoById.get(p.id) }));
      for (const d of demo) {
        if (realIds.has(d.id)) continue;
        merged.push({
          demo: d,
          p: {
            id: d.id, machineId: d.machineId, code: d.code, area: d.area, name: d.name,
            fieldV: d.valueV, level: 0, levelLabel: LEVEL_LABEL[0],
            fanStatus: 'stop', fanLabel: FAN_LABEL.stop, online: true,
            temperature: null, humidity: null, updatedAt: ts,
          },
        });
      }
      const points: PointSnapshot[] = merged.map(({ p, demo: d }) => {
        // 模拟点位：显示值取剧本值，永远在线；真实点位沿用上游值
        const sim = d != null;
        const fieldV = d ? d.valueV : p.fieldV;
        const online = sim ? true : p.online;
        // 本级生效阈值：上位机上报 > 通道独立阈值 > 全局阈值
        const lv = levelsForPoint(p.id, d);
        // 滞回 + 连续帧确认：阈值附近来回抖不会反复刷告警（详见 stableLevel）
        const level = this.stableLevel(p.id, fieldV, lv.levels);
        // 风机工况：真实采集点位未绑定风机→「未配置」，不按电压派生；模拟演示点位纯展示，
        // 沿用「告警→运行 / 正常→待机」的电压派生着色，便于看大屏效果。
        const noValue = !online || fieldV == null || !Number.isFinite(fieldV);
        const fanConfigured = sim || fanBoundIds.has(p.id);
        const derived: FanStatus = noValue ? 'fault' : level > 0 ? 'run' : 'stop';
        // MQTT 模式：设备回传的真实 DO 状态是权威值，不能被电压派生覆盖（否则手动/自动控制的闭环显示不出来）
        const fanStatus: FanStatus = (!fanConfigured && !sim)
          ? 'unconfigured'
          : raw.fanStatusAuthoritative && !sim ? p.fanStatus : derived;
        return {
          ...p,
          fieldV,
          online,
          ...(sim ? { simulated: true } : {}),
          level,
          levelLabel: LEVEL_LABEL[level],
          levels: lv.levels,
          levelsSource: lv.source,
          fanStatus,
          fanConfigured,
          fanLabel: FAN_LABEL[fanStatus],
        };
      });
      // readings 只带显示名（非 deviceId），可能重名；按名索引判级所用的阈值配置，
      // 同名却解析出不同阈值者标记为歧义（null），读数回落全局，避免误染同名通道。
      const levelsByName = new Map<string, LevelConfig | null>();
      for (const p of points) {
        const lv = p.levels ?? levelsForPoint(p.id, demoById.get(p.id)).levels;
        const prev = levelsByName.get(p.name);
        if (prev === null) continue;
        if (prev === undefined) { levelsByName.set(p.name, lv); continue; }
        if (prev.level1 !== lv.level1 || prev.level2 !== lv.level2 || prev.level3 !== lv.level3) {
          levelsByName.set(p.name, null);
        }
      }
      // 采集节奏：按实测最快传感器间隔决定本帧推送周期（档位带滞回，避免抖动）
      const sample = this.upstream.diagnostics?.().sample;
      const pushMs = this.cadence.update(sample?.minIntervalMs ?? null, points.length);
      // 点位详情的实时趋势与统计：仅内存缓存第三方快照，不落库、不形成第二数据源
      this.trend.append(points, ts);
      this.trend.prune(points.map(p => p.id));
      /**
       * 模拟点位的「历史回放」：模拟值由剧本生成，不走真实报文，
       * 适配器的历史环形缓冲里自然没有它们，所以这里每帧把显示值补写一条，
       * 否则点开历史回放永远是「该时间范围内暂无历史采样数据」。
       * 已经被演示值顶替的真实点位不补写，避免和真实报文重复记两份。
       */
      if (this.upstream.recordHistory) {
        for (const p of points) {
          if (!p.simulated || realIds.has(p.id)) continue;
          this.upstream.recordHistory(p.id, {
            t: ts, v: p.fieldV, level: p.level,
            temperature: p.temperature, humidity: p.humidity,
          });
        }
      }
      // 历史采样落库（跨重启 / 跨天可查）：按 HISTORY_PERSIST_INTERVAL_MS 降采样，一个点位一行
      void this.persistHistory(points, ts);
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
      // 底部实时表格：模拟点位各出一行（带「模拟」标记），真实点位沿用上游读数；
      // 同主键已被演示值顶替的不再重复出行。
      const byId = new Map(points.map(p => [p.id, p]));
      const demoIds = new Set(demo.map(d => d.id));
      const clock = clockCN(ts);
      const simRows: Reading[] = demo.flatMap(d => {
        const p = byId.get(d.id);
        return p ? [{
          id: `SIM-${d.id}`, pointId: d.id, area: d.area, point: d.name,
          valueV: p.fieldV, level: p.level, simulated: true,
          temperature: '--', humidity: '--', time: clock,
        }] : [];
      });
      const readings: Reading[] = [
        ...simRows.slice(0, 12),
        ...raw.readings
          .filter(r => !(r.pointId && (demoIds.has(r.pointId) || disabledIds.has(r.pointId))))
          .slice(0, 6)
          .map(r => ({
            ...r,
            level: gradeByVoltage(r.valueV, levelsByName.get(r.point) ?? cfg.levels),
          })),
      ];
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
        readings,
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

  /** 每个点位上次落库时间（降采样用：采集 2Hz，但不需要 2Hz 存库） */
  private readonly lastPersistAt = new Map<string, number>();
  /** 上次清理保留期数据的时间 */
  private lastPruneAt = 0;

  /**
   * 历史采样落库：把本轮每个点位的当前值按 `HISTORY_PERSIST_INTERVAL_MS` 降采样写一条。
   * 目的只有一个——让「历史回放」在服务重启后、跨天查询时仍然有数据（第三方 MQTT 不存历史）。
   * 写库失败不影响大屏推送，只记一条 warn。
   */
  private async persistHistory(points: PointSnapshot[], ts: string): Promise<void> {
    const interval = env.HISTORY_PERSIST_INTERVAL_MS;
    if (!interval) return;
    const now = Date.parse(ts);
    if (!Number.isFinite(now)) return;
    const rows: HistorySample[] = [];
    for (const p of points) {
      if (!Number.isFinite(p.fieldV)) continue;
      const last = this.lastPersistAt.get(p.id) ?? 0;
      if (now - last < interval) continue;
      this.lastPersistAt.set(p.id, now);
      rows.push({
        pointId: p.id, t: ts, v: p.fieldV, level: p.level,
        temperature: p.temperature ?? null, humidity: p.humidity ?? null,
      });
    }
    // 点位被删/停用后回收降采样状态，避免无限增长
    if (this.lastPersistAt.size > points.length + 32) {
      const keep = new Set(points.map(p => p.id));
      for (const key of this.lastPersistAt.keys()) if (!keep.has(key)) this.lastPersistAt.delete(key);
    }
    try {
      if (rows.length) await this.store.appendHistory(rows);
      // 保留期清理：启动后第一次 + 每小时一次
      if (now - this.lastPruneAt > 3_600_000) {
        this.lastPruneAt = now;
        const before = new Date(now - env.HISTORY_RETENTION_DAYS * 86_400_000).toISOString();
        const removed = await this.store.pruneHistory(before);
        if (removed) logger.info('history_pruned', { removed, before, retentionDays: env.HISTORY_RETENTION_DAYS });
      }
    } catch (err) {
      logger.warn('history_persist_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** 控制成功后立即乐观更新并广播，下一次轮询以第三方数据校正 */  applyFanStatus(pointId: string, fanStatus: 'run' | 'stop'): void {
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
