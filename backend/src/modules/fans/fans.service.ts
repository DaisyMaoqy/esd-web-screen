import { randomUUID } from 'node:crypto';
import type { AppContext } from '../../shared/context.js';
import type { CommandAudit, FanConfig, RelayConfig, RelayTestResult, ScreenSnapshot, UpstreamParams } from '../../shared/types.js';
import type { FanCommand } from '../../upstream/UpstreamClient.js';
import { badRequest, conflict, notFound } from '../../errors/AppError.js';
import { defaultFanConfig } from '../../db/store.js';
import { logger } from '../../shared/logger.js';

export interface CommandOutcome {
  pointId: string;
  command: FanCommand;
  fanStatus: FanCommand;
  accepted: boolean;
  /** true = 模拟模式，仅记录/更新大屏，未驱动真实继电器 */
  simulated: boolean;
  message: string;
}

type FanConfigInput = Omit<FanConfig, 'pointId' | 'updatedAt'>;

/** 判断继电器关键参数是否变化（只改阈值/开关时无需停机） */
const relayKey = (r: RelayConfig): string =>
  [r.enabled, r.host, r.port, r.slaveId, r.doChannel, r.reverseDirection].join('|');

/** 风机阈值/继电器参数来自第三方参数接口；本系统库只留控制审计 */
export class FanService {
  private lastAutoAt = new Map<string, number>();

  constructor(private readonly ctx: AppContext) {}

  /** 点位列表与第三方参数合并：未配置的点位给出可编辑的默认值 */
  async listConfigs(): Promise<FanConfig[]> {
    const p = await this.ctx.params.get();
    const saved = new Map(p.fans.map(c => [c.pointId, c]));
    const points = this.ctx.snapshots.get()?.points ?? [];
    const ids = [...new Set([...points.map(x => x.id), ...saved.keys()])];
    return ids.map(id => saved.get(id) ?? defaultFanConfig(id));
  }

  async getConfig(pointId: string): Promise<FanConfig> {
    return (await this.ctx.params.get()).fans.find(f => f.pointId === pointId) ?? defaultFanConfig(pointId);
  }

  /** 保存配置：写回第三方参数接口，立即生效、无需重启；切换继电器前先安全停机 */
  async saveConfig(pointId: string, input: FanConfigInput): Promise<FanConfig> {
    if (input.startThresholdV <= input.stopThresholdV) {
      throw badRequest('启动阈值必须大于停止阈值（滞回，避免继电器抖动）');
    }
    const snap = this.ctx.snapshots.get();
    if (!snap?.points.some(p => p.id === pointId)) throw notFound(`点位 ${pointId} 不存在`);
    if (input.relay.enabled && !input.relay.host) {
      throw badRequest('启用真实继电器时必须填写串口服务器 IP');
    }
    const before = await this.getConfig(pointId);
    await this.safeStopBeforeSwitch(pointId, before, input);
    const saved: FanConfig = { ...input, pointId, updatedAt: new Date().toISOString() };
    await this.ctx.params.write(p => {
      // 在写前拉取的最新参数上校验 DO 路号唯一，避免并发覆盖
      const others = p.fans.filter(f => f.pointId !== pointId);
      this.assertChannelUnique(others, input.relay);
      return { ...p, fans: [...others, saved] };
    });
    logger.info('fan_config_saved', { pointId, relayEnabled: saved.relay.enabled, doChannel: saved.relay.doChannel });
    return saved;
  }

  /** 「测试连接」：只读探测，支持传入尚未保存的草稿配置；不写审计、不改变风机状态 */
  async testRelay(pointId: string, relay?: RelayConfig): Promise<RelayTestResult> {
    if (!this.ctx.snapshots.get()?.points.some(p => p.id === pointId)) throw notFound(`点位 ${pointId} 不存在`);
    const cfg = relay ?? (await this.getConfig(pointId)).relay;
    if (cfg.enabled && !cfg.host) throw badRequest('启用真实继电器时必须填写串口服务器 IP');
    const started = Date.now();
    const probe = await this.ctx.upstream.testRelay(cfg);
    return {
      ...probe,
      latencyMs: Date.now() - started,
      mode: cfg.enabled && this.ctx.upstream.name !== 'mock' ? 'real' : 'simulated',
    };
  }

  /** 控制命令：鉴权由路由中间件完成；此处只承载业务规则与编排 */
  async command(
    pointId: string, command: FanCommand, operator: string, source: 'manual' | 'auto' = 'manual',
  ): Promise<CommandOutcome> {
    const snap = this.ctx.snapshots.get();
    if (!snap?.points.some(p => p.id === pointId)) throw notFound(`点位 ${pointId} 不存在`);
    const cfg = await this.getConfig(pointId);
    if (!cfg.enabled) throw conflict(`点位 ${pointId} 风机已停用，请先在配置弹窗中启用`);

    // 模拟模式（未启用真实继电器）：只记录命令 + 更新大屏，绝不驱动设备
    const simulated = !cfg.relay.enabled;
    let result: { accepted: boolean; message: string };
    if (simulated) {
      result = { accepted: true, message: '模拟模式：命令仅记录并更新大屏，未驱动真实继电器' };
    } else {
      try {
        result = await this.ctx.upstream.sendCommand(pointId, command, cfg.relay);
      } catch (err) {
        await this.audit(pointId, command, source, operator, 'rejected', err instanceof Error ? err.message : '下发失败');
        throw err;
      }
    }
    if (!result.accepted) {
      await this.audit(pointId, command, source, operator, 'rejected', result.message);
      // 「拒绝」与「未确认」要区分：MQTT 网关未回执时 message 已自带原因，这里不预设结论
      throw conflict(`风机控制未执行：${result.message}`);
    }
    await this.audit(pointId, command, source, operator, 'accepted', result.message);
    this.ctx.snapshotService.applyFanStatus(pointId, command);
    logger.info('fan_command', { pointId, command, source, operator, simulated });
    return { pointId, command, fanStatus: command, accepted: true, simulated, message: result.message };
  }

  /** 同一串口服务器（host:port:slaveId）下，DO 路号不得被两个点位占用 */
  private assertChannelUnique(others: FanConfig[], relay: RelayConfig): void {
    if (!relay.enabled || !relay.host) return;
    const clash = others.find(c =>
      c.relay.enabled && c.relay.host === relay.host && c.relay.port === relay.port &&
      c.relay.slaveId === relay.slaveId && c.relay.doChannel === relay.doChannel);
    if (clash) {
      throw badRequest(
        `DO 路号冲突：${relay.host}:${relay.port} 从站 ${relay.slaveId} 的第 ${relay.doChannel} 路已被点位 ${clash.pointId} 占用`,
      );
    }
  }

  /**
   * 截图说明「切换前会先安全停机」：仅在继电器关键参数变化、且原配置为真实模式且风机运行中时，
   * 用旧链路下发一次停机；停机失败则阻断保存，避免配置已改而设备仍在运行。
   */
  private async safeStopBeforeSwitch(pointId: string, before: FanConfig, after: FanConfigInput): Promise<void> {
    if (relayKey(before.relay) === relayKey(after.relay)) return;
    if (!before.relay.enabled) return;
    const point = this.ctx.snapshots.get()?.points.find(p => p.id === pointId);
    if (point?.fanStatus !== 'run') return;
    const res = await this.ctx.upstream.sendCommand(pointId, 'stop', before.relay);
    if (!res.accepted) throw conflict(`切换前安全停机被拒绝：${res.message}，配置未保存`);
    await this.audit(pointId, 'stop', 'manual', 'system:config-switch', 'accepted', `切换继电器配置前安全停机：${res.message}`);
    this.ctx.snapshotService.applyFanStatus(pointId, 'stop');
    logger.info('relay_switch_safe_stop', { pointId });
  }

  private async audit(
    pointId: string, command: FanCommand, source: 'manual' | 'auto',
    operator: string, result: CommandAudit['result'], message: string,
  ): Promise<void> {
    await this.ctx.store.insertAudit({
      id: randomUUID(), pointId, command, source, operator, result, message,
      createdAt: new Date().toISOString(),
    });
  }

  async listAudit(limit: number): Promise<CommandAudit[]> { return this.ctx.store.listAudit(limit); }

  /** 自动联动（默认关闭）：超过启动阈值开机、低于停止阈值停机，60s 节流 + 滞回 */
  async evaluateAuto(snapshot: ScreenSnapshot | null): Promise<void> {
    if (!snapshot) return;
    const p: UpstreamParams = await this.ctx.params.get();
    const cfgs = p.fans.filter(c => c.autoMode && c.enabled);
    for (const c of cfgs) {
      const point = snapshot.points.find(x => x.id === c.pointId);
      if (!point || point.fanStatus === 'fault') continue;
      const v = Math.abs(point.fieldV);
      let target: FanCommand | null = null;
      if (v >= c.startThresholdV && point.fanStatus === 'stop') target = 'run';
      if (v <= c.stopThresholdV && point.fanStatus === 'run') target = 'stop';
      if (!target) continue;
      const last = this.lastAutoAt.get(c.pointId) ?? 0;
      if (Date.now() - last < 60_000) continue;
      this.lastAutoAt.set(c.pointId, Date.now());
      try { await this.command(c.pointId, target, 'system:auto', 'auto'); }
      catch (err) { logger.warn('auto_fan_command_failed', { pointId: c.pointId, message: err instanceof Error ? err.message : String(err) }); }
    }
  }
}
