/** 与后端 backend/src/shared/types.ts 保持同一套字段语义 */
export type FanStatus = 'run' | 'stop' | 'fault' | 'unconfigured';
export type AlarmLevel = 0 | 1 | 2 | 3;

export interface PointSnapshot {
  /** 点位主键：`${machineId}:${设备编号}` */
  id: string; machineId?: string; code: string; area: string; name: string;
  /** true = 该点位当前显示「模拟模式」的演示值 */
  simulated?: boolean;
  fieldV: number; level: AlarmLevel; levelLabel: string;
  /** 该点位当前生效的三级报警阈值（上位机上报 > 链路独立阈值 > 全局阈值） */
  levels?: LevelConfig; levelsSource?: LevelsSource;
  fanStatus: FanStatus; fanLabel: string; fanConfigured?: boolean; online: boolean;
  temperature: number | null; humidity: number | null; updatedAt: string;
}
export interface Reading {
  id: string; area: string; point: string; valueV: number; level: AlarmLevel;
  /** 点位主键（后端透传；缺省时按名称匹配点位） */
  pointId?: string;
  /** true = 数值来自「模拟模式」配置，不是真实采集 */
  simulated?: boolean;
  temperature: string; humidity: string; time: string;
}
export interface OfflineEvent { id: string; area: string; point: string; status: string; time: string }
/** 左列「实时概况 / 静电报警统计」派生指标，口径对齐桌面工具 kpi.js */
export interface Overview {
  onlinePoints: number; offlinePoints: number; totalPoints: number;
  onlineRate: number; normalRate: number;
  level1: number; level2: number; level3: number; peakV: number;
  pending: number; refreshSeconds: number; networkStatus: string;
  /** 设备实际采集速度（ms，后端按 SensorData 到达节奏实测；无数据时为 null） */
  dataIntervalMs?: number | null;
  /** 多采集程序时最慢那一路（与 dataIntervalMs 相同表示全场同速） */
  dataIntervalMaxMs?: number | null;
  /** 接入的采集程序（上位机）数量 */
  cadenceSources?: number;
  /** 大屏推送周期（ms，后端按采集速度自适应下发） */
  pushIntervalMs?: number;
}
export interface LevelConfig { level1: number; level2: number; level3: number }
/** 三级报警阈值来源：device=上位机逐传感器上报；channel=链路配置独立阈值；global=全局阈值 */
export type LevelsSource = 'device' | 'channel' | 'global';
export interface BuzzerConfig { enabled: boolean; lv1: boolean; lv2: boolean; lv3: boolean }
export interface GlobalConfig { levels: LevelConfig; buzzer: BuzzerConfig }
export interface RelayConfig {
  enabled: boolean;      // 启用真实继电器；false = 模拟模式（只记录不驱动）
  host: string;          // 串口服务器 IP
  port: number;          // 开关量 IO 端口，默认 3022
  slaveId: number;       // Modbus 从站地址，默认 1
  doChannel: number;     // DO 路号 1~4
  reverseDirection: boolean; // 反转开关方向（常闭触点）
}
export interface RelayTestResult {
  reachable: boolean; message: string; latencyMs: number; mode: 'real' | 'simulated';
}

/** 采集链路配置（与桌面工具 ESD-CONFIG/screen-config.json 字段兼容） */
export interface AreaOption { prefix: string; name: string }
export interface AcqChannel {
  slave: number; deviceId: string; label: string; levels: LevelConfig | null;
  /** 加入配置的时间戳（ISO），用于按时间倒序排列；旧数据缺省视为最早 */
  createdAt?: string;
}
export interface AcqLink {
  linkId: string; host: string; port: number;
  interval: number; timeout: number; retries: number;
  protocol: 'rtu' | 'tcp'; mock: boolean; enabled: boolean;
  slaves: AcqChannel[];
  /** 加入配置的时间戳（ISO），用于按时间倒序排列；旧数据缺省视为最早 */
  createdAt?: string;
}
export interface AcqConfigDoc {
  links: AcqLink[]; areas: AreaOption[]; version: number; updatedAt: string;
}
export interface AcqConfigInput { links: AcqLink[]; areas: AreaOption[] }
export interface FanConfig {
  pointId: string; enabled: boolean; autoMode: boolean;
  startThresholdV: number; stopThresholdV: number;
  relay: RelayConfig; updatedAt: string;
}
export interface FanConfigInput {
  enabled: boolean; autoMode: boolean; startThresholdV: number;
  stopThresholdV: number; relay: RelayConfig;
}
/* ============ 实时拓扑（仅 MQTT 直连模式提供，来自网关实时报文，只读） ============ */
export interface LiveSensor {
  id: string; name: string; addr: number | null; lineId: string;
  /** 设备原始编号（id 为 machineId:sensorNumber，显示时优先用这个） */
  sensorNumber?: string;
  deviceType: string; ip: string; port: number | null;
  configured: boolean; online: boolean; valueV: number | null;
  ageMs: number | null; doChannel: number | null; ioDevice: string | null;
  /** 设备上报的风机启停阈值与来源（未上报为 null/缺省） */
  fanStartV?: number | null; fanStopV?: number | null; fanThresholdMode?: string | null;
  /** 设备上报的三级报警阈值（sensorConfigRet.alarmLevels）；未上报为 null/缺省 */
  alarmLevels?: LevelConfig | null;
}
export interface LiveIoBinding {
  channel: number; sensorNumber: string; sensorName: string;
  /** 启动（动作）阈值，设备侧维护 */
  threshold: number | null;
  /** 停止（释放）阈值，设备当前固件未上报时为 null（网页显示「--」） */
  stopThreshold?: number | null;
  /** 阈值来源：manual=手动阈值，follow-alarm-level3=跟随三级报警 */
  thresholdMode?: string | null;
  startThreshold?: number | null;
  stopThresholdV?: number | null;
}
export interface LiveIoDevice {
  ip: string; port: number; connected: boolean; ageMs: number | null;
  stale: boolean; do: boolean[]; bindings: LiveIoBinding[];
  enabled?: boolean | null;
  slaveId?: number | null;
  channel?: number | null;
  invertLogic?: boolean | null;
  reverseDirection?: boolean | null;
  connectTimeoutMs?: number | null;
  reconnectMs?: number | null;
  threshold?: number | null;
  stopThreshold?: number | null;
  thresholdMode?: string | null;
  thresholdSource?: string | null;
  thresholdChannel?: number | null;
}
export interface LiveLink {
  linkId: string; host: string; port: number | null;
  total: number; online: number; sensors: LiveSensor[];
}
export interface LiveArea { code: string; total: number; online: number }
export interface LiveTopology {
  ts: string; links: LiveLink[]; areas: LiveArea[]; ioDevices: LiveIoDevice[];
}
export interface ScreenSnapshot {
  ts: string; overview: Overview; points: PointSnapshot[];
  readings: Reading[]; offlineEvents: OfflineEvent[];
  legend: LevelConfig; broadcastText: string;
  /** 实时拓扑（MQTT 模式才有；http/mock 模式缺省） */
  topology?: LiveTopology;
}
export interface ApiEnvelope<T> { code: number; message: string; data: T; requestId: string }
export interface ApiError { error: { code: string; message: string; requestId: string; details?: unknown } }

/* ============ 点位详情（实时监测 / 历史回放） ============ */
export interface TrendPoint {
  t: string; v: number;
  temperature: number | null; humidity: number | null; level: AlarmLevel;
}
export interface TrendStats {
  count: number; max: number | null; min: number | null; avg: number | null;
  maxLevel: AlarmLevel; windowHours: number; since: string | null;
}
/** GET /points/:id/detail：趋势来自第三方快照的内存滚动缓存，不落库 */
export interface PointDetail {
  point: PointSnapshot; trend: TrendPoint[]; stats: TrendStats;
  trendSeconds: number; levels: LevelConfig; levelsSource?: LevelsSource; source: 'upstream-snapshot';
}
export interface HistoryRow {
  t: string; v: number; level: AlarmLevel;
  temperature: number | null; humidity: number | null;
}
/** GET /points/:id/history：唯一数据源是第三方历史接口 */
export interface PointHistory {
  pointId: string; rows: HistoryRow[]; total: number; truncated: boolean;
  from: string; to: string; source: 'upstream' | 'mock';
}

/** 角色：viewer 只读展示界面；admin 可编辑配置、控制风机、管理用户 */
export type UserRole = 'admin' | 'viewer';
export interface PublicUser {
  id: string; username: string; role: UserRole; enabled: boolean;
  ver: number; createdAt: string; lastLoginAt: string | null;
}
/** 告警记录（GET /events）：0→≥1 开事件、回 0 关事件 */
export interface AlarmEvent {
  id: string; pointId: string; area: string; level: AlarmLevel;
  peakV: number; startTime: string; endTime: string | null;
  status: 'active' | 'closed';
}
/** GET /events 分页结果：行 + 总数 + 各等级条数（等级胶囊徽标） */
export interface AlarmPage {
  rows: AlarmEvent[];
  total: number;
  facets: { 1: number; 2: number; 3: number };
  page: number;
  pageSize: number;
}
/** 工艺参数来源诊断（权威源为第三方接口） */
export interface ParamState {
  source: 'upstream' | 'cache' | 'seed';
  fetchedAt: string; stale: boolean; writable: boolean;
  upstreamName: string; version: number; updatedAt: string;
}
