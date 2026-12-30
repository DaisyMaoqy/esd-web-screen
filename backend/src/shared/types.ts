/** 领域模型：前后端共用同一套字段语义（前端 src/types/domain.ts 与之对齐） */
export type FanStatus = 'run' | 'stop' | 'fault' | 'unconfigured';
export type AlarmLevel = 0 | 1 | 2 | 3;

export interface PointSnapshot {
  /** 点位主键：`${machineId}:${设备编号}` */
  id: string;
  /** 采集程序（上位机）机器 ID，多台上位机时用于区分同编号设备 */
  machineId?: string;
  /** 设备编号原文（如 W03Z-GZ），不含展示前缀 */
  code: string;
  /** true = 该点位当前显示的是「模拟模式」配置的演示值，不是真实采集 */
  simulated?: boolean;
  area: string;
  name: string;
  fieldV: number;
  level: AlarmLevel;
  levelLabel: string;
  /** 该点位当前生效的三级报警阈值（上位机上报 > 链路独立阈值 > 全局阈值） */
  levels?: LevelConfig;
  /** 生效阈值来源：device=上位机上报；channel=链路配置独立阈值；global=全局阈值 */
  levelsSource?: LevelsSource;
  fanStatus: FanStatus;
  fanLabel: string;
  /** 该点位是否绑定了风机（DO 继电器/风机配置）；false 时风机工况显示「未配置」，不按电压派生 */
  fanConfigured?: boolean;
  online: boolean;
  temperature: number | null;
  humidity: number | null;
  updatedAt: string;
}

/** 阈值来源：上位机逐传感器上报 / 链路配置独立阈值 / 全局阈值 */
export type LevelsSource = 'device' | 'channel' | 'global';

export interface Reading {
  id: string;
  /** 对应的点位主键（用于点行打开点位详情；上游未给时前端按名称回退匹配） */
  pointId?: string;
  area: string;
  point: string;
  valueV: number;
  level: AlarmLevel;
  /** true = 该行数值来自「模拟模式」配置，不是真实采集 */
  simulated?: boolean;
  temperature: string;
  humidity: string;
  time: string;
}

export interface OfflineEvent {
  id: string;
  area: string;
  point: string;
  status: string;
  time: string;
}

/**
 * 左列「实时概况 / 静电报警统计」派生指标，口径对齐 esd-screen-monitor 的 kpi.js：
 * 全部由第三方快照点位 + 进程内趋势缓存实时计算，不落库、不形成第二数据源。
 */
export interface Overview {
  onlinePoints: number;         // 在线传感器
  offlinePoints: number;        // 离线
  totalPoints: number;          // 接入点位（配置总数）
  onlineRate: number;           // 在线率 = 在线 / 接入点位（%）
  normalRate: number;           // 在线点位正常率 = 在线且无报警 / 在线（%）
  level1: number; level2: number; level3: number; // 各级报警点位数
  peakV: number;                // 峰值(V)：近 2 分钟全场最大绝对电压
  pending: number;
  refreshSeconds: number;
  networkStatus: string;
  /** 设备实际采集速度（ms，来自 SensorData 到达间隔实测；协议无该字段，只能按报文节奏推导） */
  dataIntervalMs?: number | null;
  /** 多采集程序时最慢那路（与 dataIntervalMs 相同表示全场同速） */
  dataIntervalMaxMs?: number | null;
  /** 接入的采集程序（上位机）数量，>1 时界面显示台数与区间 */
  cadenceSources?: number;
  /** 大屏推送周期（ms，自适应于采集速度；前端按它合并渲染） */
  pushIntervalMs?: number;
}

export interface LevelConfig { level1: number; level2: number; level3: number }
export interface BuzzerConfig { enabled: boolean; lv1: boolean; lv2: boolean; lv3: boolean }

export interface GlobalConfig {
  levels: LevelConfig;
  buzzer: BuzzerConfig;
}

/**
 * 继电器连接设置（对齐已连通的串口服务器实物，如 SLK-S508R）：
 * 一台串口服务器带 4 路 DO，点位只指定「接在第几路」；帧构造由第三方网关负责。
 */
export interface RelayConfig {
  /** 启用真实继电器；false = 模拟模式（只记录命令/更新大屏，不驱动设备） */
  enabled: boolean;
  /** 串口服务器 IP 地址 */
  host: string;
  /** 开关量 IO 端口，默认 3022 */
  port: number;
  /** Modbus 从站地址，默认 1 */
  slaveId: number;
  /** DO 路号：风机接在第几路继电器输出（1~4） */
  doChannel: number;
  /** 反转开关方向：风机接常闭触点时勾选（点「开」发断开帧、点「关」发闭合帧） */
  reverseDirection: boolean;
}

/** 测试连接结果：只读探测，不下发控制帧、不改变风机状态 */
export interface RelayTestResult {
  reachable: boolean;
  message: string;
  latencyMs: number;
  /** 模拟/未启用真实继电器时的提示 */
  mode: 'real' | 'simulated';
}

/* ============ 采集链路配置（与桌面工具 ESD-CONFIG/screen-config.json 字段兼容） ============ */

/** 厂区/区域前缀选项，对应「厂区管理」 */
export interface AreaOption { prefix: string; name: string }

/** 从站通道 = 一个传感器点位 */
export interface AcqChannel {
  /** Modbus 从站地址 1~247 */
  slave: number;
  /** 通道 ID，所有链路全局唯一（建议 ESD-01 格式），用于与第三方点位 id 对齐 */
  deviceId: string;
  /** 现场点位名称：厂区前缀 + 设备名（如 ZKFL1M03A），最长 32 */
  label: string;
  /** 独立阈值；null = 用全局阈值（对应桌面工具 levelsFor(deviceId)） */
  levels: LevelConfig | null;
  /** 加入配置时间戳（ISO），用于按时间倒序；旧数据可缺省 */
  createdAt?: string;
}

/** 一条串口服务器采集链路 */
export interface AcqLink {
  linkId: string;
  host: string;
  port: number;
  /** 采集间隔 ms，200~600000 */
  interval: number;
  /** 单次往返超时 ms，2000~60000 */
  timeout: number;
  retries: number;
  protocol: 'rtu' | 'tcp';
  /** 模拟模式：不连真实设备（测试连接按钮隐藏） */
  mock: boolean;
  enabled: boolean;
  slaves: AcqChannel[];
  /** 加入配置时间戳（ISO），用于按时间倒序；旧数据可缺省 */
  createdAt?: string;
}

/** 整份配置文档：支持「保存设置 / 恢复上一版」 */
export interface AcqConfigDoc {
  links: AcqLink[];
  areas: AreaOption[];
  version: number;
  updatedAt: string;
}

/** PUT /links 请求体 */
export interface AcqConfigInput { links: AcqLink[]; areas: AreaOption[] }

/** 配置弹窗新增：具体点位风机配置（开关 / 阈值 / 继电器连接设置） */
export interface FanConfig {
  pointId: string;
  enabled: boolean;
  autoMode: boolean;
  startThresholdV: number;
  stopThresholdV: number;
  relay: RelayConfig;
  updatedAt: string;
}

export interface CommandAudit {
  id: string;
  pointId: string;
  command: 'run' | 'stop';
  source: 'manual' | 'auto';
  operator: string;
  result: 'accepted' | 'rejected';
  message: string;
  createdAt: string;
}

export interface AlarmEvent {
  id: string;
  pointId: string;
  area: string;
  level: AlarmLevel;
  peakV: number;
  startTime: string;
  endTime: string | null;
  status: 'active' | 'closed';
}

/* ============ 实时拓扑（仅 MQTT 直连模式提供，全部来自设备实时报文，只读） ============ */

/** 网关实时配置/上报中的一个传感器（点位） */
export interface LiveSensor {
  /** 点位唯一键：`machineId:sensorNumber`（多采集程序接入时避免重名互相覆盖） */
  id: string;
  /** 设备原始 sensorNumber，如 W03Z-GZ（界面显示用） */
  sensorNumber?: string;
  /** 显示名，如 1 */
  name: string;
  /** 串口从站地址（SensorData.addr / sensorConfigRet.addr） */
  addr: number | null;
  /** 线体 / 厂区编码，如 L1 */
  lineId: string;
  /** 设备型号，如 JDC_M03 */
  deviceType: string;
  /** 传感器所在串口服务器 IP（sensorConfigRet.ip） */
  ip: string;
  /** 传感器端口（sensorConfigRet.port） */
  port: number | null;
  /** 网关配置里是否存在该传感器（sensorConfigRet 下发过） */
  configured: boolean;
  online: boolean;
  /** 最新静电压（V），未收到过数据为 null */
  valueV: number | null;
  /** 距最后一条 SensorData 的毫秒数 */
  ageMs: number | null;
  /** 绑定的 DO 通道（1~4），未绑定为 null */
  doChannel: number | null;
  /** 绑定的模拟 IO 设备，形如 192.168.0.233:3022 */
  ioDevice: string | null;
  /** 该点位风机的启动（动作）阈值，取自设备上报的 DO 绑定；未上报为 null */
  fanStartV?: number | null;
  /** 该点位风机的停止（释放）阈值；未上报为 null */
  fanStopV?: number | null;
  /** 风机阈值来源：manual=桌面端手动阈值，follow-alarm-level3=跟随三级报警；未上报为 null */
  fanThresholdMode?: string | null;
  /** 该传感器**设备上报**的三级报警阈值（sensorConfigRet.alarmLevels）；未上报为 null */
  alarmLevels?: { level1: number; level2: number; level3: number } | null;
}

/** 一路 DO 通道的绑定关系（analogIoBindingsRet） */
export interface LiveIoBinding {
  channel: number;
  sensorNumber: string;
  sensorName: string;
  /** 启动（动作）阈值，设备侧维护；未上报为 null */
  threshold: number | null;
  /** 停止（释放）阈值，设备侧维护；当前固件未上报时为 null，网页只回填显示「--」 */
  stopThreshold: number | null;
  /** 阈值来源：manual=独立手动阈值，follow-alarm-level3=跟随三级报警；旧报文可能缺省 */
  thresholdMode?: string | null;
  /** 兼容别名：启动阈值的原始字段 */
  startThreshold?: number | null;
  /** 兼容别名：停止阈值的原始字段 */
  stopThresholdV?: number | null;
}

/** 一台模拟 IO / 继电器串口服务器的实时状态（AnalogIoState + 绑定关系） */
export interface LiveIoDevice {
  ip: string;
  port: number;
  connected: boolean;
  /** 距最后一条 AnalogIoState 的毫秒数；从未收到为 null */
  ageMs: number | null;
  /** 状态帧已过期（超过 MQTT_IO_STALE_MS） */
  stale: boolean;
  /** DO1~DO4 开关状态，固定长度 4 */
  do: boolean[];
  bindings: LiveIoBinding[];
  /** 继电器是否启用（桌面端本地配置扩展字段） */
  enabled?: boolean | null;
  /** Modbus 从站地址 */
  slaveId?: number | null;
  /** 当前绑定/配置的 DO 通道；与 bindings[].channel 同源 */
  channel?: number | null;
  /** 常闭触点逻辑反转；大屏内部字段名为 reverseDirection */
  invertLogic?: boolean | null;
  reverseDirection?: boolean | null;
  /** 单次连接/读写超时，ms */
  connectTimeoutMs?: number | null;
  /** 断线重连间隔，ms */
  reconnectMs?: number | null;
  /** 单风机场景下设备级当前启动阈值；多通道时仍以 bindings[] 为准 */
  threshold?: number | null;
  /** 单风机场景下设备级当前停止阈值 */
  stopThreshold?: number | null;
  /** 设备级阈值来源；与 bindings[].thresholdMode 同义 */
  thresholdMode?: string | null;
  thresholdSource?: string | null;
  /** 设备级阈值对应的活动 DO 通道 */
  thresholdChannel?: number | null;
}

/** 一条实时采集链路（按传感器上报的串口服务器 IP:端口 分组） */
export interface LiveLink {
  /** 形如 192.168.0.233:4001；地址缺失时为「未识别链路」 */
  linkId: string;
  host: string;
  port: number | null;
  total: number;
  online: number;
  sensors: LiveSensor[];
}

/** 实时厂区（按 SensorData/sensorConfigRet 的 lineId 聚合） */
export interface LiveArea {
  code: string;
  total: number;
  online: number;
}

export interface LiveTopology {
  ts: string;
  links: LiveLink[];
  areas: LiveArea[];
  ioDevices: LiveIoDevice[];
}

export interface ScreenSnapshot {
  ts: string;
  overview: Overview;
  points: PointSnapshot[];
  readings: Reading[];
  offlineEvents: OfflineEvent[];
  legend: { level1: number; level2: number; level3: number };
  broadcastText: string;
  /** 实时拓扑（MQTT 模式才有；http/mock 模式缺省） */
  topology?: LiveTopology;
}

/** 第三方接口返回的原始快照（适配器负责归一化成 ScreenSnapshot） */
export interface UpstreamSnapshot {
  points: PointSnapshot[];
  readings: Reading[];
  offlineEvents: OfflineEvent[];
  overview?: Partial<Overview>;
  /**
   * true = points[].fanStatus 是设备真实 DO 回传值，业务层不得用电压派生覆盖。
   * 仅 MQTT 适配器会置真（AnalogIoState + 绑定关系）；mock/http 保持缺省，沿用派生逻辑。
   */
  fanStatusAuthoritative?: boolean;
}

/* ============ 点位详情（实时趋势 + 第三方历史回放） ============ */

/** 内存趋势缓冲中的采样点，语义对齐桌面工具 state.trendData 的 {t,v} */
export interface TrendPoint {
  t: string;
  v: number;
  temperature: number | null;
  humidity: number | null;
  level: AlarmLevel;
}

export interface TrendStats {
  count: number;
  max: number | null;
  min: number | null;
  avg: number | null;
  maxLevel: AlarmLevel;
  /** 缓存窗口小时数（优先按点位实际帧时间跨度推算，空缓冲回落容量 × 基准周期），用于前端标注统计口径 */
  windowHours: number;
  since: string | null;
}

/** GET /points/:id/detail */
export interface PointDetail {
  point: PointSnapshot;
  trend: TrendPoint[];
  stats: TrendStats;
  /** 最近 120 秒（按轮询周期 × 趋势点数估算），前端标题展示用 */
  trendSeconds: number;
  levels: LevelConfig;
  /** 三级阈值来源：device=上位机上报；channel=链路配置独立阈值；global=全局阈值 */
  levelsSource?: LevelsSource;
  source: 'upstream-snapshot';
}

/** 第三方历史接口返回的单条采样（字段别名由 http.ts 的 normalizeHistory 适配） */
export interface HistoryRow {
  t: string;
  v: number;
  level: AlarmLevel;
  temperature: number | null;
  humidity: number | null;
}

/** GET /points/:id/history */
export interface PointHistory {
  pointId: string;
  rows: HistoryRow[];
  total: number;
  truncated: boolean;
  from: string;
  to: string;
  source: 'upstream' | 'mock';
}

/* ============ 用户与权限 ============ */

/** viewer = 只能看展示界面；admin = 可编辑配置、控制风机、管理用户 */
export type UserRole = 'admin' | 'viewer';

export interface AppUser {
  id: string;
  username: string;
  /** scrypt 哈希（salt$hash），永不出库到前端 */
  passwordHash: string;
  role: UserRole;
  enabled: boolean;
  /** 口令/权限版本号：改密或停用后旧 access token 立即失效 */
  ver: number;
  createdAt: string;
  lastLoginAt: string | null;
}

export type PublicUser = Omit<AppUser, 'passwordHash'>;

/* ============ 第三方参数（权威源在第三方接口） ============ */

/**
 * 第三方参数文档：全局阈值、风机控制阈值/继电器、采集链路与点位、厂区。
 * 本系统不把这些工艺参数落到本地库，避免与第三方形成双主源。
 */
export interface UpstreamParams {
  global: GlobalConfig;
  fans: FanConfig[];
  links: AcqLink[];
  areas: AreaOption[];
  version: number;
  updatedAt: string;
}

/** 参数来源诊断：upstream=本次从第三方拉取，cache=缓存回退，seed=默认种子 */
export type ParamSource = 'upstream' | 'cache' | 'seed';

export interface ParamState {
  source: ParamSource;
  fetchedAt: string;
  /** true = 第三方接口异常，正在使用最近一次成功值 */
  stale: boolean;
  writable: boolean;
  upstreamName: string;
  version: number;
  updatedAt: string;
}
