import type { AppContext } from '../../shared/context.js';
import { badRequest, notFound } from '../../errors/AppError.js';
import { logger } from '../../shared/logger.js';
import type { AcqConfigDoc, AcqConfigInput, AcqLink, LevelConfig, RelayConfig, RelayTestResult, UpstreamParams } from '../../shared/types.js';

const validLevels = (l: LevelConfig): boolean =>
  l.level1 > 0 && l.level1 < l.level2 && l.level2 < l.level3 && l.level3 <= 3000;

const asDoc = (p: UpstreamParams): AcqConfigDoc => ({
  links: p.links, areas: p.areas, version: p.version, updatedAt: p.updatedAt,
});

/**
 * 服务层：采集链路配置的跨记录业务规则与编排。
 * 参数来自第三方接口（经 ParamGateway 读透），本系统库不另存一份。
 */
export class LinkService {
  constructor(private readonly ctx: AppContext) {}

  async get(): Promise<AcqConfigDoc> { return asDoc(await this.ctx.params.get()); }

  async save(input: AcqConfigInput): Promise<AcqConfigDoc> {
    this.assertBusinessRules(input);
    const doc = asDoc(await this.ctx.params.write(p => ({ ...p, links: input.links, areas: input.areas })));
    // 独立阈值可能变化，立即用新配置重算快照，无需等下一轮轮询
    await this.ctx.snapshotService.refresh();
    logger.info('acq_config_saved', {
      version: doc.version, links: doc.links.length,
      channels: doc.links.reduce((n, l) => n + l.slaves.length, 0),
    });
    return doc;
  }

  async restore(): Promise<AcqConfigDoc> {
    const doc = asDoc(await this.ctx.params.restore());
    await this.ctx.snapshotService.refresh();
    logger.info('acq_config_restored', { version: doc.version });
    return doc;
  }

  /** 「测试连接」：只读探测串口服务器；模拟模式只做参数检查，不触碰网络设备 */
  async test(linkId: string, draft?: AcqLink): Promise<RelayTestResult> {
    const doc = await this.get();
    const link = draft ?? doc.links.find(l => l.linkId === linkId);
    if (!link) throw notFound(`链路 ${linkId} 不存在`);
    if (draft) this.assertLink(draft, []);
    if (link.mock) {
      return { reachable: true, message: '模拟模式：未连接真实设备，参数校验通过', latencyMs: 0, mode: 'simulated' };
    }
    const relay: RelayConfig = {
      enabled: true, host: link.host, port: link.port,
      slaveId: link.slaves[0]?.slave ?? 1, doChannel: 1, reverseDirection: false,
    };
    const started = Date.now();
    const probe = await this.ctx.upstream.testRelay(relay);
    return {
      ...probe,
      latencyMs: Date.now() - started,
      mode: this.ctx.upstream.name === 'mock' ? 'simulated' : 'real',
    };
  }

  /** 跨记录规则：链路 ID / 厂区前缀 / 通道 ID 全局唯一，从站地址链路内唯一 */
  private assertBusinessRules(input: AcqConfigInput): void {
    const linkIds = new Set<string>();
    const deviceIds = new Map<string, string>();
    for (const l of input.links) {
      this.assertLink(l, [...linkIds]);
      linkIds.add(l.linkId);
      const slaves = new Set<number>();
      for (const s of l.slaves) {
        if (slaves.has(s.slave)) throw badRequest(`${l.linkId}：从站地址 ${s.slave} 重复，同一链路下从站地址须唯一`);
        slaves.add(s.slave);
        const where = deviceIds.get(s.deviceId);
        if (where) throw badRequest(`通道 ID「${s.deviceId}」与「${where}」重复，会导致数据互相覆盖`);
        deviceIds.set(s.deviceId, `${l.linkId} 从站${s.slave}`);
        if (s.levels && !validLevels(s.levels)) {
          throw badRequest(`${l.linkId} 从站${s.slave} 独立阈值须满足 0 < 一级 < 二级 < 三级 ≤ 3000`);
        }
      }
    }
    const prefixes = new Set<string>();
    for (const a of input.areas) {
      if (prefixes.has(a.prefix)) throw badRequest(`厂区编码「${a.prefix}」重复`);
      prefixes.add(a.prefix);
    }
  }

  private assertLink(l: AcqLink, others: string[]): void {
    if (others.includes(l.linkId)) throw badRequest(`链路标识「${l.linkId}」重复`);
    if (!l.host) throw badRequest(`${l.linkId}：服务器 IP 不能为空`);
    for (const s of l.slaves) {
      if (!s.deviceId) throw badRequest(`${l.linkId}：通道 ID 不能为空`);
      if (!s.label) throw badRequest(`${l.linkId} 从站${s.slave}：点位名称不能为空`);
      if (s.label.length > 32) throw badRequest(`${l.linkId} 从站${s.slave}：点位名称最长 32 字符`);
    }
  }
}
