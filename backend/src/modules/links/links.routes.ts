import { z } from 'zod';
import { Router } from 'express';
import type { AppContext } from '../../shared/context.js';
import { ok } from '../../shared/response.js';
import { validateBody } from '../../middleware/validate.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import type { LinkService } from './links.service.js';

const HOST_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$|^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
const levelsSchema = z.object({
  level1: z.number().int().min(1).max(3000),
  level2: z.number().int().min(1).max(3000),
  level3: z.number().int().min(1).max(3000),
});

/** 与桌面工具 ESD-CONFIG/screen-config.json 同一套字段与取值域 */
const channelSchema = z.object({
  slave: z.number().int().min(1).max(247),
  deviceId: z.string().min(1).max(32),
  label: z.string().min(1).max(32),
  levels: levelsSchema.nullable(),
  /** 模拟电压(V)：链路勾了「模拟模式」时用它替换大屏该点位的实时值，仅用于演示 */
  mockV: z.number().min(-3000).max(3000).nullable().optional(),
  createdAt: z.string().optional(),
});

const linkSchema = z.object({
  linkId: z.string().regex(/^[A-Za-z0-9_-]{1,16}$/, '链路标识只能是字母/数字/下划线/短横线，最长 16 位'),
  host: z.string().min(1).max(64).refine(v => HOST_RE.test(v), '请填写合法的服务器 IP 或主机名'),
  port: z.number().int().min(1).max(65535),
  interval: z.number().int().min(200).max(600000),
  timeout: z.number().int().min(2000).max(60000),
  retries: z.number().int().min(0).max(10),
  protocol: z.enum(['rtu', 'tcp']),
  mock: z.boolean(),
  enabled: z.boolean(),
  slaves: z.array(channelSchema).max(64),
  createdAt: z.string().optional(),
});

const acqConfigSchema = z.object({
  links: z.array(linkSchema).max(32),
  areas: z.array(z.object({ prefix: z.string().min(1).max(16), name: z.string().min(1).max(32) })).max(32),
});

/** 测试连接允许携带尚未保存的链路草稿 */
const linkTestSchema = z.object({ link: linkSchema.optional() });

export function linksRoutes(ctx: AppContext, service: LinkService): Router {
  const r = Router();
  const admin = [requireAuth(ctx.store), requireRole('admin')];

  r.get('/links', async (_req, res, next) => {
    try { ok(res, await service.get()); } catch (e) { next(e); }
  });

  /** 整份保存：对应配置弹窗「保存设置」，保存前自动留存上一版 */
  r.put('/links', ...admin, validateBody(acqConfigSchema), async (req, res, next) => {
    try { ok(res, await service.save(req.body)); } catch (e) { next(e); }
  });

  /** 恢复上一版（与当前版本互换，可再次恢复） */
  r.post('/links/restore', ...admin, async (_req, res, next) => {
    try { ok(res, await service.restore()); } catch (e) { next(e); }
  });

  /** 测试连接：只读探测，不下发控制帧、不改状态、不写审计 */
  r.post('/links/:linkId/test', ...admin, validateBody(linkTestSchema), async (req, res, next) => {
    try { ok(res, await service.test(req.params.linkId, req.body.link)); } catch (e) { next(e); }
  });

  return r;
}
