import type {
  AcqConfigDoc, AcqConfigInput, AcqLink, AlarmEvent, AppUser, CommandAudit, FanConfig,
  GlobalConfig, HistoryRow, UpstreamParams,
} from '../shared/types.js';

export interface AlarmQuery {
  pointId?: string;
  area?: string;
  level?: number;
  /** 等级多选（1/2/3）；为空表示不限 */
  levels?: number[];
  status?: 'active' | 'closed';
  /** 时间窗：按开始时间过滤，ISO 字符串 */
  fromTime?: string;
  toTime?: string;
  limit: number;
  offset: number;
}

/** 告警记录查询结果：分页行 + 总数 + 各等级条数（等级胶囊徽标用，忽略等级自身筛选） */
export interface AlarmPage {
  rows: AlarmEvent[];
  total: number;
  facets: { 1: number; 2: number; 3: number };
}

/** 历史采样（落库口径）：点位主键 + 一条读数，供「历史回放」跨重启/跨天查询 */
export interface HistorySample extends HistoryRow {
  pointId: string;
}

/** 历史查询结果：分页行 + 窗口内总条数（用于「共 N 条」与截断提示） */
export interface HistoryPage {
  rows: HistoryRow[];
  total: number;
}

/** 仓储层契约：服务层只依赖此接口，数据库实现可替换（依赖注入） */
export interface Store {  init(): Promise<void>;
  ping(): Promise<void>;

  getGlobalConfig(): Promise<GlobalConfig>;
  saveGlobalConfig(c: GlobalConfig): Promise<void>;

  /** 采集链路配置：整份读写 + 上一版备份（对应「保存设置 / 恢复上一版」） */
  getAcqConfig(): Promise<AcqConfigDoc>;
  saveAcqConfig(input: AcqConfigInput): Promise<AcqConfigDoc>;
  restoreAcqConfig(): Promise<AcqConfigDoc | null>;

  listFanConfigs(): Promise<FanConfig[]>;
  getFanConfig(pointId: string): Promise<FanConfig | null>;
  upsertFanConfig(c: FanConfig): Promise<FanConfig>;

  insertAudit(a: CommandAudit): Promise<void>;
  listAudit(limit: number): Promise<CommandAudit[]>;

  insertAlarmEvent(e: AlarmEvent): Promise<void>;
  closeAlarmEvents(pointId: string, endTime: string): Promise<void>;
  listAlarmEvents(q: AlarmQuery): Promise<AlarmPage>;

  /**
   * 历史采样落库：MQTT 第三方不保存历史，本系统自己攒一份，
   * 这样「历史回放」在服务重启后、以及跨天查询时仍然有数据。
   */
  appendHistory(rows: HistorySample[]): Promise<void>;
  /** 按点位 + 时间窗查历史，rows 按时间正序；total 为窗口内总数（不受 limit 影响） */
  queryHistory(pointId: string, from: string, to: string, limit: number): Promise<HistoryPage>;
  /** 清理早于 before 的采样（保留期由 HISTORY_RETENTION_DAYS 决定），返回删除条数 */
  pruneHistory(before: string): Promise<number>;

  saveRefreshToken(hash: string, expiresAt: string, userId: string): Promise<void>;
  /** 原子消费：存在则返回 userId 并删除（轮换），不存在返回 null */
  takeRefreshToken(hash: string): Promise<string | null>;
  deleteRefreshToken(hash: string): Promise<void>;

  /* 用户与权限：本系统自有元数据，存于第三方托管的库中；不触碰第三方业务数据 */
  getUserByUsername(username: string): Promise<AppUser | null>;
  getUserById(id: string): Promise<AppUser | null>;
  listUsers(): Promise<AppUser[]>;
  insertUser(u: AppUser): Promise<void>;
  updateUser(u: AppUser): Promise<void>;
  deleteUser(id: string): Promise<void>;

  close(): Promise<void>;
}

export const DEFAULT_GLOBAL_CONFIG: GlobalConfig = {
  // 对齐桌面工具 ESD-CONFIG/screen-config.json；声音提醒默认开启（报警必须能听到），分级全勾
  levels: { level1: 200, level2: 600, level3: 1300 },
  buzzer: { enabled: true, lv1: true, lv2: true, lv3: true },
};

/**
 * 第三方参数接口不可用时的兜底种子（mock 适配器亦以此初始化）。
 * 注意：这是「无第三方环境」的演示种子，生产环境权威值一律来自第三方接口。
 */
export function defaultUpstreamParams(): UpstreamParams {
  const acq = defaultAcqConfig();
  return {
    global: structuredClone(DEFAULT_GLOBAL_CONFIG),
    fans: [],
    links: acq.links,
    areas: acq.areas,
    version: acq.version,
    updatedAt: acq.updatedAt,
  };
}

export function defaultFanConfig(pointId: string): FanConfig {
  return {
    pointId,
    enabled: true,
    autoMode: false,
    startThresholdV: 500,
    stopThresholdV: 200,
    // 默认模拟模式：不驱动真实设备，联调/演示安全；启用真实继电器时再填串口服务器 IP
    relay: { enabled: false, host: '', port: 3022, slaveId: 1, doChannel: 1, reverseDirection: false },
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 默认采集链路种子：本地开发/演示期收敛为单链路 L1，从站通道 deviceId 与大屏
 * 实际展示的点位（mock 数据源 P01..P06）一一对应，避免「链路配置」弹窗里的
 * 点位与大屏所见不一致。现场接入真实串口服务器时在此补充链路与 host/port。
 * 厂区字典保留备用，未挂点位的前缀不会出现在链路里。
 */
export const DEFAULT_AREAS = [
  { prefix: 'ZKFL1', name: '中科飞龙2' },
  { prefix: 'CELL-', name: 'CELL' },
  { prefix: 'ARRAY-', name: 'ARRAY' },
  { prefix: 'CF-', name: 'CF' },
  { prefix: 'RSC-', name: 'RSC' },
];

const link = (
  linkId: string, host: string, port: number, opts: Partial<AcqLink> = {},
  slaves: Array<[number, string, string]> = [],
): AcqLink => ({
  linkId, host, port,
  interval: 1000, timeout: 2000, retries: 1, protocol: 'rtu',
  mock: true, enabled: false, ...opts,
  slaves: slaves.map(([slave, deviceId, label]) => ({ slave, deviceId, label, levels: null })),
});

export function defaultAcqConfig(): AcqConfigDoc {
  return {
    areas: structuredClone(DEFAULT_AREAS),
    links: [
      link('L1', '192.168.1.174', 4001, { mock: true, enabled: true }, [
        [1, 'P01', 'CELL-IN_CV'], [2, 'P02', 'CELL-AP2'], [3, 'P03', 'ARRAY-AP2'],
        [4, 'P04', 'CF-API'], [5, 'P05', 'ARRAY-API'], [6, 'P06', 'CELL-AP2'],
      ]),
    ],
    version: 0,
    updatedAt: new Date().toISOString(),
  };
}
