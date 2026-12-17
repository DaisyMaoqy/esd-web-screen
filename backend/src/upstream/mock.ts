import { randomUUID } from 'node:crypto';
import { defaultUpstreamParams } from '../db/store.js';
import type { FanStatus, OfflineEvent, PointSnapshot, Reading, RelayConfig, UpstreamParams, UpstreamSnapshot } from '../shared/types.js';
import type { CommandResult, FanCommand, ParamsWriteResult, RelayProbeResult, UpstreamClient } from './UpstreamClient.js';

/** 无第三方环境时的模拟数据源：6 组点位与原型大屏一致，便于本地开发与 Docker 冒烟 */
const SEED: Array<{ id: string; area: string; name: string; fieldV: number; fanStatus: FanStatus }> = [
  { id: 'P01', area: 'CELL', name: 'IN_CV', fieldV: -176.2, fanStatus: 'run' },
  { id: 'P02', area: 'CELL', name: 'AP2', fieldV: 362.0, fanStatus: 'run' },
  { id: 'P03', area: 'ARRAY', name: 'AP2', fieldV: 621.0, fanStatus: 'run' },
  { id: 'P04', area: 'CF', name: 'API', fieldV: 574.0, fanStatus: 'run' },
  { id: 'P05', area: 'ARRAY', name: 'API', fieldV: -277.0, fanStatus: 'fault' },
  { id: 'P06', area: 'CELL', name: 'AP2', fieldV: 1124.0, fanStatus: 'stop' },
];

const hhmmss = (d = new Date()): string => d.toLocaleTimeString('zh-CN', { hour12: false });
const signed = (v: number): string => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;

export class MockUpstreamClient implements UpstreamClient {
  readonly name = 'mock';
  private states = SEED.map(s => ({ ...s }));
  private tick = 0;
  /** 模拟第三方参数库：与真实 http 适配器同契约，本地演示/冒烟可完整走读写链路 */
  private params = defaultUpstreamParams();

  async fetchParams(): Promise<UpstreamParams> { return structuredClone(this.params); }
  async saveParams(p: UpstreamParams): Promise<ParamsWriteResult> {
    this.params = structuredClone(p);
    return { accepted: true, message: `模拟第三方参数已保存 · v${p.version}` };
  }

  async fetchSnapshot(): Promise<UpstreamSnapshot> {
    this.tick += 1;
    const now = new Date().toISOString();
    const points: PointSnapshot[] = this.states.map((s, i) => {
      const fieldV = Math.round((s.fieldV + Math.sin(this.tick / 2 + i) * 12) * 10) / 10;
      return {
        id: s.id, code: `SENSOR · FAN ${String(i + 1).padStart(2, '0')}`,
        area: s.area, name: s.name, fieldV,
        level: 0, levelLabel: '无', fanStatus: s.fanStatus, fanLabel: '',
        online: true,
        temperature: 28.2 + i * 0.3, humidity: 52.9 + i * 0.6,
        updatedAt: now,
      };
    });
    const readings: Reading[] = points.map((p, i) => ({
      id: `R-${this.tick}-${i}`, area: p.area, point: p.name,
      valueV: p.fieldV, level: 0,
      temperature: `${p.temperature?.toFixed(1)}℃`, humidity: `${p.humidity?.toFixed(1)}%`,
      time: hhmmss(new Date(Date.now() - i * 37_000)),
    }));
    const offlineEvents: OfflineEvent[] = [
      { id: 'O1', area: 'ARRAY', point: 'AK_OUT', status: '离线', time: hhmmss(new Date(Date.now() - 60_000)) },
      { id: 'O2', area: 'CF', point: 'AP2', status: '离线', time: hhmmss(new Date(Date.now() - 300_000)) },
      { id: 'O3', area: 'CF', point: 'AK_OUT', status: '离线', time: hhmmss(new Date(Date.now() - 420_000)) },
    ];
    return { points, readings, offlineEvents, overview: { pending: 15, networkStatus: '监测网络运行正常' } };
  }

  async sendCommand(pointId: string, command: FanCommand, _relay: unknown): Promise<CommandResult> {
    const s = this.states.find(x => x.id === pointId);
    if (!s) return { accepted: false, message: '点位不存在' };
    s.fanStatus = command;
    return { accepted: true, message: `模拟继电器已${command === 'run' ? '吸合' : '断开'} · ${randomUUID().slice(0, 8)}` };
  }

  /** 内置模拟数据源：只做参数完整性检查，不触碰任何网络设备 */
  async testRelay(relay: RelayConfig): Promise<RelayProbeResult> {
    if (relay.enabled && !relay.host) return { reachable: false, message: '请填写串口服务器 IP' };
    return {
      reachable: true,
      message: `模拟探测通过 · ${relay.host || '未配置 IP'}:${relay.port} 从站${relay.slaveId} DO${relay.doChannel}（未驱动设备）`,
    };
  }
}

export const formatSigned = signed;
