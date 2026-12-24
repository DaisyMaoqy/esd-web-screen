import type { HistoryRow, LevelConfig, LiveTopology, RelayConfig, UpstreamParams, UpstreamSnapshot } from '../shared/types.js';

export type FanCommand = 'run' | 'stop';

/** 历史回放查询条件：ISO 时间串，limit 由 env.HISTORY_MAX_ROWS 约束 */
export interface HistoryQuery {
  pointId: string;
  from: string;
  to: string;
  limit: number;
}

export interface CommandResult {
  accepted: boolean;
  message: string;
}

/** 连通性探测结果：只读，不下发任何控制帧 */
export interface RelayProbeResult {
  reachable: boolean;
  message: string;
}

/** 现场联调诊断：推模式（MQTT）下连接与设备在线摘要，挂在 /api/v1/ready 的 upstreamDetail */
export interface UpstreamDiagnostics {
  /** Broker 地址（已抹掉账号口令） */
  broker: string;
  /** MQTT 连接是否处于已连接状态 */
  connected: boolean;
  /** 收到过的报文类型与条数（判断到底有没有数据进来） */
  messageCounts: Record<string, number>;
  /** 最近一条报文的时间与距今秒数 */
  lastMessageAt: string | null;
  lastMessageAgoMs: number | null;
  sensors: { total: number; online: number; offline: number };
  /** 模拟 IO / 串口服务器：connected 来自设备自报，ageMs 用于判断帧是否还在刷新 */
  ioDevices: Array<{ ip: string; port: number; connected: boolean; ageMs: number | null; do: boolean[] }>;
  /** DO ↔ 传感器绑定通道数 */
  bindingChannels: number;
  /**
   * 设备实际采集速度（由 SensorData 到达间隔中位数实测）。
   * 第三方协议没有「读取速度」字段，只能按报文节奏推导；上位机改读取速度后这里自动跟着变。
   */
  sample?: {
    intervalMs: number | null;
    hz: number | null;
    samples: number;
    updatedAt: string | null;
    /** 最快那一路传感器（决定大屏推送节奏） */
    minIntervalMs: number | null;
    /** 最慢那一路（多采集程序时界面显示区间） */
    maxIntervalMs: number | null;
    /** 按采集程序（machineId）聚合：每台一个采集速度 */
    machines: Array<{ machineId: string; sensors: number; intervalMs: number | null; offlineTimeoutMs: number | null }>;
  };
}

export interface ParamsWriteResult {
  accepted: boolean;
  message: string;
}

/**
 * 第三方接口适配器契约：换供应商/换字段只改 http.ts 的归一化函数，业务层零改动。
 * fetchParams/saveParams 承载工艺参数（全局阈值/风机阈值/链路点位）的唯一权威源，
 * 本系统数据库不再保存这些参数，避免与第三方形成双主源。
 */
export interface UpstreamClient {
  readonly name: string;
  fetchSnapshot(): Promise<UpstreamSnapshot>;
  /** 点位历史采样：由第三方历史库提供，本系统不落采样数据 */
  fetchHistory(q: HistoryQuery): Promise<HistoryRow[]>;
  fetchParams(): Promise<UpstreamParams>;
  saveParams(p: UpstreamParams): Promise<ParamsWriteResult>;
  sendCommand(pointId: string, command: FanCommand, relay: RelayConfig): Promise<CommandResult>;
  testRelay(relay: RelayConfig): Promise<RelayProbeResult>;
  /** 可选：进程退出前释放长连接（MQTT 等推模式适配器实现；mock/http 无需实现） */
  close?(): Promise<void>;
  /** 可选：现场联调诊断摘要（仅 mqtt 实现，挂在 /ready 的 upstreamDetail） */
  diagnostics?(): UpstreamDiagnostics;
  /** 可选：推模式下「收到新传感器报文」回调注册（仅 mqtt 实现；Poller 据此合并推送） */
  onData?(cb: () => void): () => void;
  /** 可选：实时拓扑（实时链路 / 厂区 / 继电器 IO 状态，仅 mqtt 实现，挂在快照的 topology） */
  liveTopology?(): LiveTopology;
  /**
   * 可选：上位机逐传感器上报的各级报警阈值（key = 点位主键 `${machineId}:${sensorNumber}`）。
   * 仅 MQTT 适配器实现（来自 sensorConfigRet / SensorData 的 alarmLevels 字段）；
   * 未上报的点位不出现在返回对象里，由调用方回退到链路独立阈值 / 全局阈值。
   */
  reportedLevels?(): Record<string, LevelConfig>;
  /**
   * 可选：把一条采样写进历史缓冲（仅推模式实现）。
   * 真实采集由适配器自己写入；演示/模拟点位没有真实报文，由 SnapshotService 每帧补写，
   * 否则模拟点位点开「历史回放」永远是空的。
   */
  recordHistory?(pointId: string, row: HistoryRow): void;
}
