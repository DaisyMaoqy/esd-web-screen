import type { AppContext } from '../../shared/context.js';
import { notFound } from '../../errors/AppError.js';
import type { Overview, PointSnapshot, Reading, OfflineEvent, ScreenSnapshot } from '../../shared/types.js';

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
}
