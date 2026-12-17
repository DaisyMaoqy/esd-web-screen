import type { Store } from '../db/store.js';
import type { UpstreamClient } from '../upstream/UpstreamClient.js';
import type { ParamGateway } from '../upstream/ParamGateway.js';
import type { EventBus } from '../realtime/EventBus.js';
import type { SnapshotStore } from '../realtime/SnapshotStore.js';
import type { SnapshotService } from '../realtime/SnapshotService.js';
import type { TrendBuffer } from '../realtime/TrendBuffer.js';
import type { FanService } from '../modules/fans/fans.service.js';
import type { RefreshTokenService } from '../middleware/auth.js';

/** 依赖注入容器：控制器/服务只依赖接口，便于单测替换仓储层 */
export interface AppContext {
  store: Store;
  upstream: UpstreamClient;
  /** 工艺参数读透网关：所有阈值/风机/链路配置的唯一读写入口 */
  params: ParamGateway;
  bus: EventBus;
  snapshots: SnapshotStore;
  snapshotService: SnapshotService;
  /** 第三方快照的内存滚动缓存：仅供点位详情趋势/统计，非持久化采样库 */
  trend: TrendBuffer;
  fanService: FanService;
  refreshTokens: RefreshTokenService;
}
