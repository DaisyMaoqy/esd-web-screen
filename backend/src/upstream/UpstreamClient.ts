import type { HistoryRow, RelayConfig, UpstreamParams, UpstreamSnapshot } from '../shared/types.js';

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
}
