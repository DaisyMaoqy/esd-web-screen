import { z } from 'zod';

/** 集中式环境变量校验：启动时快速失败，任何配置缺失都不允许带病上线 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:8080'),

  ADMIN_USER: z.string().min(1).default('admin'),
  ADMIN_PASSWORD: z.string().min(8, 'ADMIN_PASSWORD 至少 8 位'),
  VIEWER_USER: z.string().min(1).default('viewer'),
  VIEWER_PASSWORD: z.string().min(8, 'VIEWER_PASSWORD 至少 8 位').default('View@Screen2026'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET 至少 32 位'),
  /** 兼容旧配置保留：当前代码未使用（刷新令牌走随机串 + SHA256 存储），可选；若填写仍要求 ≥32 位 */
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET 至少 32 位').optional(),

  UPSTREAM_MODE: z.enum(['mock', 'http']).default('mock'),
  UPSTREAM_BASE_URL: z.string().url().optional(),
  UPSTREAM_TOKEN: z.string().optional(),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().min(500).default(5000),
  UPSTREAM_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).default(6000),
  UPSTREAM_COMMAND_PATH: z.string().default('/fans/{id}/command'),
  UPSTREAM_RELAY_TEST_PATH: z.string().default('/relay/test'),
  UPSTREAM_SNAPSHOT_PATH: z.string().default('/monitor/snapshot'),
  UPSTREAM_READINGS_PATH: z.string().default('/monitor/readings'),
  UPSTREAM_OFFLINE_PATH: z.string().default('/monitor/offline'),
  /** 点位历史回放：GET 带 pointId/from/to/limit，返回采样数组 */
  UPSTREAM_HISTORY_PATH: z.string().default('/monitor/history'),
  /** 工艺参数权威源：全局阈值 / 风机阈值与继电器 / 采集链路与点位 */
  UPSTREAM_PARAMS_PATH: z.string().default('/monitor/params'),
  /** readonly = 第三方仅提供读接口，所有配置编辑返回 403 明确提示 */
  UPSTREAM_PARAMS_WRITE: z.enum(['enabled', 'readonly']).default('enabled'),
  /** 参数读透缓存 TTL（ms），避免每轮轮询都打第三方 */
  UPSTREAM_PARAMS_TTL_MS: z.coerce.number().int().min(500).default(10000),
  /** 点位详情趋势缓冲容量（点/点位），默认 14400 ≈ 6s 轮询 × 24 小时；纯内存不落库 */
  TREND_BUFFER_SIZE: z.coerce.number().int().min(60).max(100_000).default(14_400),
  /** 单次历史查询最多返回条数，与桌面工具口径一致 */
  HISTORY_MAX_ROWS: z.coerce.number().int().min(100).max(20_000).default(5000),

  DB_DRIVER: z.enum(['postgres', 'memory']).default('memory'),
  DATABASE_URL: z.string().optional(),
  DB_SSL: z.enum(['true', 'false']).default('false'),
  DATA_DIR: z.string().default('/app/data'),
}).superRefine((v, ctx) => {
  if (v.UPSTREAM_MODE === 'http') {
    if (!v.UPSTREAM_BASE_URL) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['UPSTREAM_BASE_URL'], message: 'http 模式必须配置 UPSTREAM_BASE_URL' });
    if (!v.UPSTREAM_TOKEN) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['UPSTREAM_TOKEN'], message: 'http 模式必须配置 UPSTREAM_TOKEN' });
  }
  if (v.DB_DRIVER === 'postgres' && !v.DATABASE_URL) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['DATABASE_URL'], message: 'postgres 驱动必须配置 DATABASE_URL' });
  }
  if (v.NODE_ENV === 'production' && v.CORS_ORIGIN.includes('*')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['CORS_ORIGIN'], message: '生产环境禁止通配符 CORS' });
  }
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map(i => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  // eslint-disable-next-line no-console
  console.error(`[FATAL] 环境变量校验失败，服务拒绝启动：\n${issues}`);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  corsOrigins: parsed.data.CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean),
  dbSsl: parsed.data.DB_SSL === 'true',
  paramsWritable: parsed.data.UPSTREAM_PARAMS_WRITE === 'enabled',
};
export type Env = typeof env;
