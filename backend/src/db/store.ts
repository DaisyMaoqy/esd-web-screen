import type {
  AcqConfigDoc, AcqConfigInput, AcqLink, AlarmEvent, AppUser, CommandAudit, FanConfig,
  GlobalConfig, UpstreamParams,
} from '../shared/types.js';

export interface AlarmQuery {
  pointId?: string;
  area?: string;
  level?: number;
  status?: 'active' | 'closed';
  limit: number;
  offset: number;
}

/** 仓储层契约：服务层只依赖此接口，数据库实现可替换（依赖注入） */
export interface Store {
  init(): Promise<void>;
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
  listAlarmEvents(q: AlarmQuery): Promise<{ rows: AlarmEvent[]; total: number }>;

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
  // 对齐桌面工具 ESD-CONFIG/screen-config.json 与配置弹窗截图
  levels: { level1: 200, level2: 600, level3: 1300 },
  buzzer: { enabled: false, lv1: true, lv2: true, lv3: true },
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
 * 默认采集链路种子：逐字段对齐桌面工具 ESD-CONFIG/screen-config.json，
 * 现场已有配置可直接平移，无需重新录入 5 条链路与 21 个从站通道。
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
      link('L5', '192.168.1.233', 4003, {}, [[1, 'ESD-03', 'ZKFL1M03']]),
      link('L4', '192.168.1.233', 4002, {}, [
        [1, 'ESD-02', 'ZKFL1W03Z'], [2, 'ESD-02-1', 'ZKFL1W03Z2'],
      ]),
      link('L3', '192.168.1.233', 4001, { mock: false, enabled: true }, [[1, 'ESD-01', 'ZKFL1M03A']]),
      link('L1', '192.168.1.174', 4001, { mock: false }, [
        [1, 'ESD-01_mxcv8vzj0', 'CELL-AITE0300'], [2, 'ESD-02_mxfhz1ox1', 'CF-AITE3000'],
        [3, 'ESD-03_mxfhz1ox2', 'ARRAY-AITE0300'], [4, 'ESD-04', 'ARRAY-AITE1500'],
        [5, 'ESD-05', 'CELL-AITE1500'],
      ]),
      link('L2', '192.168.1.175', 4001, {}, [
        [1, 'ESD-13', 'TEST-ESD01'], [2, 'ESD-14', 'TEST-ESD02'], [3, 'ESD-15', 'RSC-ESD01'],
        [4, 'ESD-16', 'RSC-ESD02'], [5, 'ESD-17', 'RSC-ESD03'], [6, 'ESD-18', 'CELL-AITE2000'],
        [7, 'ESD-19', 'ARRAY-AITE2000'], [8, 'ESD-20', 'CF-ESD03'], [9, 'ESD-21', 'PV-ESD03'],
        [10, 'ESD-22', 'DET-ESD03'], [11, 'ESD-23', 'TEST-ESD03'], [12, 'ESD-24', 'RSC-ESD03'],
      ]),
    ],
    version: 0,
    updatedAt: new Date().toISOString(),
  };
}
