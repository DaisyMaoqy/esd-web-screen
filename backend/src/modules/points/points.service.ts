import type { AppContext } from '../../shared/context.js';
import { notFound, upstreamError } from '../../errors/AppError.js';
import { env } from '../../config/env.js';
import { gradeByVoltage } from '../../realtime/SnapshotService.js';
import type { HistoryQuery, UpstreamClient } from '../../upstream/UpstreamClient.js';
import type {
  LevelConfig, LevelsSource, Overview, PointDetail, PointHistory, PointSnapshot, Reading,
  OfflineEvent, ScreenSnapshot,
} from '../../shared/types.js';

export class PointsService {
  constructor(private readonly ctx: AppContext) {}

  async snapshot(): Promise<ScreenSnapshot> {
    const s = this.ctx.snapshots.get() ?? await this.ctx.snapshotService.refresh();
    if (!s) throw notFound('暂无监测数据，请检查第三方接口连通性');
    return s;
  }
  async listPoints(): Promise<PointSnapshot[]> { return (await this.snapshot()).points; }
  async getPoint(id: string): Promise<PointSnapshot> {
    const p = (await this.snapshot()).points.find(x => x.id === id);
    if (!p) throw notFound(`点位 ${id} 不存在`);
    return p;
  }
  async overview(): Promise<Overview> { return (await this.snapshot()).overview; }
  async readings(limit = 12): Promise<Reading[]> { return (await this.snapshot()).readings.slice(0, limit); }
  async offlineEvents(limit = 12): Promise<OfflineEvent[]> { return (await this.snapshot()).offlineEvents.slice(0, limit); }

  /**
   * 当前生效阈值与来源：上位机逐传感器上报优先（MQTT 模式 sensorConfigRet.alarmLevels），
   * 其次链路配置的通道独立阈值，最后全局阈值（语义与桌面工具 levelsFor(deviceId) 一致）。
   */
  async effectiveLevels(deviceId: string): Promise<{ levels: LevelConfig; source: LevelsSource }> {
    const reported = this.ctx.upstream.reportedLevels?.()[deviceId];
    if (reported) return { levels: reported, source: 'device' };
    const doc = await this.ctx.params.get();
    for (const l of doc.links) {
      const s = l.slaves.find(x => x.deviceId === deviceId);
      if (s?.levels) return { levels: s.levels, source: 'channel' };
    }
    return { levels: doc.global.levels, source: 'global' };
  }

  async levelsFor(deviceId: string): Promise<LevelConfig> {
    return (await this.effectiveLevels(deviceId)).levels;
  }

  /**
   * 点位详情：当前值来自第三方快照；趋势/统计来自该快照的进程内滚动缓存（不落库）。
   * 普通用户（viewer）也可查看，属于「展示界面」范畴。
   */
  async detail(id: string): Promise<PointDetail> {
    const point = await this.getPoint(id);
    const eff = await this.effectiveLevels(id);
    // 基准周期用当前实测推送节奏（无实测样本时回落 env 轮询间隔）
    const pollMs = this.ctx.snapshotService?.pushIntervalMs ?? env.UPSTREAM_POLL_INTERVAL_MS;
    return {
      point,
      trend: this.ctx.trend.recent(id, 120),
      stats: this.ctx.trend.stats(id, pollMs),
      trendSeconds: Math.round(120 * pollMs / 1000),
      levels: eff.levels,
      levelsSource: eff.source,
      source: 'upstream-snapshot',
    };
  }

  /**
   * 历史回放：优先查落库的采样（重启后、跨天都能查）；
   * 库里这段窗口没有数据时（未开启落库 / 库刚建 / 该点位是新加的），
   * 回退到适配器的进程内环形缓冲，保证「刚刚发生的」一定能看到。
   */
  async history(id: string, q: Omit<HistoryQuery, 'pointId'>): Promise<PointHistory> {
    await this.getPoint(id);
    const levels = await this.levelsFor(id);
    let rows: Awaited<ReturnType<UpstreamClient['fetchHistory']>> = [];
    let total = 0;
    let source: PointHistory['source'] = this.ctx.upstream.name === 'mock' ? 'mock' : 'upstream';
    if (env.HISTORY_PERSIST_INTERVAL_MS > 0) {
      const page = await this.ctx.store.queryHistory(id, q.from, q.to, q.limit);
      rows = page.rows;
      total = page.total;
    }
    if (!rows.length) {
      try {
        const buffered = await this.ctx.upstream.fetchHistory({ pointId: id, ...q });
        rows = buffered;
        total = buffered.length;
        if (this.ctx.upstream.name === 'mock') source = 'mock';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw upstreamError(`第三方历史数据接口不可用：${msg}`);
      }
    }
    const graded = rows.map(r => ({ ...r, level: gradeByVoltage(r.v, levels) }));
    return {
      pointId: id,
      rows: graded,
      total,
      truncated: total > graded.length,
      from: q.from,
      to: q.to,
      source,
    };
  }
}
