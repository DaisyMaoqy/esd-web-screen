import type { AlarmLevel, PointSnapshot } from '../shared/types.js';

/** 单个采样点：与桌面工具 state.trendData 的 {t,v} 语义一致，补齐温湿度与等级供统计/回放 */
export interface TrendPoint {
  t: string;
  v: number;
  temperature: number | null;
  humidity: number | null;
  level: AlarmLevel;
}

/** 服务运行期统计（非持久化采样库）：第三方快照每轮滚动写入内存 */
export interface TrendStats {
  count: number;
  max: number | null;
  min: number | null;
  avg: number | null;
  maxLevel: AlarmLevel;
  windowHours: number;
  since: string | null;
}

/**
 * 进程内环形缓冲：传感器数据的权威源仍是第三方接口，这里只缓存最近 N 轮快照，
 * 用于「点位详情」的实时趋势与统计，不写入数据库、重启后重新累计。
 * 容量 TREND_BUFFER_SIZE 为点/点位；覆盖时长 = 容量 × 实际帧间隔，
 * 随推送节奏变化（推得快则覆盖短、推得慢则覆盖长），不再写死 24h。
 */
export class TrendBuffer {
  private readonly series = new Map<string, TrendPoint[]>();

  constructor(private readonly capacity = 14_400) {}

  /** 每轮第三方快照归一化后写入；离线点位不记数值，避免把 0 当采样值 */
  append(points: PointSnapshot[], ts = new Date().toISOString()): void {
    for (const p of points) {
      if (!p.online || !Number.isFinite(p.fieldV)) continue;
      const arr = this.series.get(p.id) ?? [];
      arr.push({
        t: p.updatedAt || ts,
        v: p.fieldV,
        temperature: p.temperature,
        humidity: p.humidity,
        level: p.level,
      });
      if (arr.length > this.capacity) arr.splice(0, arr.length - this.capacity);
      this.series.set(p.id, arr);
    }
  }

  /** 最近 limit 点（图表用），按时间正序 */
  recent(id: string, limit = 120): TrendPoint[] {
    const arr = this.series.get(id) ?? [];
    return arr.slice(-Math.max(1, limit)).map(p => ({ ...p }));
  }

  /**
   * 缓存窗口内的统计。windowHours 优先用该点位实际帧时间戳（首末点）推算真实跨度；
   * 缓冲为空、时间戳不可解析时，回落为「容量 × 基准轮询周期」的估算值。
   */
  stats(id: string, pollIntervalMs: number): TrendStats {
    const arr = this.series.get(id) ?? [];
    const fallbackHours = (this.capacity * pollIntervalMs) / 3_600_000;
    if (!arr.length) {
      return { count: 0, max: null, min: null, avg: null, maxLevel: 0, windowHours: Math.round(fallbackHours), since: null };
    }
    let max = -Infinity, min = Infinity, sum = 0, maxLevel = 0 as AlarmLevel;
    for (const p of arr) {
      if (p.v > max) max = p.v;
      if (p.v < min) min = p.v;
      sum += p.v;
      if (p.level > maxLevel) maxLevel = p.level;
    }
    const first = Date.parse(arr[0].t);
    const last = Date.parse(arr[arr.length - 1].t);
    const spanMs = Number.isFinite(first) && Number.isFinite(last) && last >= first ? last - first : null;
    const windowHours = spanMs !== null && spanMs > 0
      ? spanMs / 3_600_000
      : fallbackHours;
    return {
      count: arr.length,
      max, min,
      avg: sum / arr.length,
      maxLevel,
      windowHours: Math.round(windowHours * 10) / 10,
      since: arr[0].t,
    };
  }

  /**
   * 全场近 windowMs 内的最大绝对电压（桌面工具 kpi.js「峰值(V)」口径：
   * 近 2 分钟滚动窗口内所有点位 |v| 的最大值，窗口空时由调用方保底取当前瞬时值）。
   * 按轮询周期换算成每点位最近 N 个点，避免每次刷新全量扫描整段缓冲。
   */
  peakAbs(windowMs: number, pollIntervalMs: number): number {
    const limit = Math.max(1, Math.ceil(windowMs / Math.max(1, pollIntervalMs)));
    let peak = 0;
    for (const arr of this.series.values()) {
      for (const p of arr.slice(-limit)) if (Math.abs(p.v) > peak) peak = Math.abs(p.v);
    }
    return peak;
  }

  /** 点位消失时清理，避免长期运行内存增长 */
  prune(activeIds: string[]): void {
    const keep = new Set(activeIds);
    for (const id of this.series.keys()) if (!keep.has(id)) this.series.delete(id);
  }
}
