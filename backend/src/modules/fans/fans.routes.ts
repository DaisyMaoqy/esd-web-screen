import { z } from 'zod';
import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';
import { ok } from '../../shared/response.js';
import { validateBody, validateQuery, queryOf } from '../../middleware/validate.js';
import { requireAuth, requireRole, type AuthedRequest } from '../../middleware/auth.js';
import type { FanService } from './fans.service.js';

const commandSchema = z.object({ command: z.enum(['run', 'stop']) });

const HOST_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$|^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;

/** 对齐实物：串口服务器 IP / 3022 / Modbus 从站 / DO 路号 1~4 / 反转开关方向 */
const relaySchema = z.object({
  enabled: z.boolean(),                       // 启用真实继电器；false = 模拟模式
  host: z.string().max(64).refine(v => v === '' || HOST_RE.test(v), '请填写合法的串口服务器 IP 或主机名'),
  port: z.number().int().min(1).max(65535),
  slaveId: z.number().int().min(1).max(247),
  doChannel: z.number().int().min(1).max(4),
  reverseDirection: z.boolean(),
});

/** 配置弹窗「点位风机配置」落库结构：开关 / 阈值 / 继电器连接设置 */
const fanConfigSchema = z.object({
  enabled: z.boolean(),
  autoMode: z.boolean(),
  startThresholdV: z.number().int().min(1).max(3000),
  stopThresholdV: z.number().int().min(0).max(3000),
  relay: relaySchema,
});

const auditQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
/** 测试连接允许携带尚未保存的草稿配置；不传则用已保存配置 */
const relayTestSchema = z.object({ relay: relaySchema.optional() });

export function fansRoutes(ctx: AppContext, service: FanService): Router {
  const r = Router();
  /** 写操作统一 admin 独占：viewer 只读展示界面 */
  const admin = [requireAuth(ctx.store), requireRole('admin')];

  r.get('/fans', async (_req, res, next) => {
    try {
      const s = ctx.snapshots.get();
      ok(res, (s?.points ?? []).map(p => ({
        pointId: p.id, area: p.area, name: p.name,
        fanStatus: p.fanStatus, fanLabel: p.fanLabel, updatedAt: p.updatedAt,
      })));
    } catch (e) { next(e); }
  });

  r.get('/fans/configs', async (_req, res, next) => {
    try { ok(res, await service.listConfigs()); } catch (e) { next(e); }
  });

  r.get('/fans/commands', validateQuery(auditQuery), async (req, res, next) => {
    try { ok(res, await service.listAudit(queryOf<{ limit: number }>(req).limit)); } catch (e) { next(e); }
  });

  r.get('/fans/:id/config', async (req, res, next) => {
    try { ok(res, await service.getConfig(req.params.id)); } catch (e) { next(e); }
  });

  r.put('/fans/:id/config', ...admin, validateBody(fanConfigSchema), async (req, res, next) => {
    try { ok(res, await service.saveConfig(req.params.id, req.body)); } catch (e) { next(e); }
  });

  /** 「测试连接」：只读探测串口服务器网络通畅，不下发控制帧、不改变风机状态 */
  r.post('/fans/:id/relay/test', ...admin, validateBody(relayTestSchema), async (req, res, next) => {
    try { ok(res, await service.testRelay(req.params.id, req.body.relay)); } catch (e) { next(e); }
  });

  /** 控制每个风机运行状态：只读大屏匿名，写操作仅 admin */
  r.post('/fans/:id/command', ...admin, validateBody(commandSchema), async (req: AuthedRequest, res, next) => {
    try {
      ok(res, await service.command(req.params.id, req.body.command, req.principal?.userId ?? 'unknown', 'manual'));
    } catch (e) { next(e); }
  });

  return r;
}
