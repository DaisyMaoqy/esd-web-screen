import { z } from 'zod';

/**
 * 把 `.env` 里的「留空」视为「未配置」。
 * 没有这层处理时，`ADMIN_PASSWORD=`（空串）会命中 min(8) 校验，导致静态账密模式也无法启动。
 */
const blankAsUndefined = <T extends z.ZodTypeAny>(inner: T) =>
  z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? undefined : v), inner);

/** 集中式环境变量校验：启动时快速失败，任何配置缺失都不允许带病上线 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:8080'),

  /**
   * 鉴权模式（2026-12-21 用户决定）：
   *   static = 固定账密 admin/admin123、viewer/viewer123 + 固定不透明 token，不签发 JWT、不读写用户表（默认）
   *   jwt    = 原来的库内用户 + JWT 访问令牌 + httpOnly 刷新令牌（后续要恢复时改这一个变量）
   */
  AUTH_MODE: z.enum(['static', 'jwt']).default('static'),
  /**
   * 刷新 Cookie 的 Secure 属性：
   *   auto（默认）= 请求确实是 HTTPS（直连 TLS 或反代带 X-Forwarded-Proto: https）才加；
   *   true / false = 强制加 / 强制不加。
   * 内网 http://IP:端口 部署时生产模式若强制 Secure，浏览器会直接丢弃 Cookie → 刷新即掉登录。
   */
  COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),
  /** 静态模式下 admin 的令牌（放在 Authorization: Bearer 里），建议部署时改成随机串 */
  STATIC_ADMIN_TOKEN: z.string().min(16, 'STATIC_ADMIN_TOKEN 至少 16 位').default('esd-static-admin-token-2026'),
  STATIC_VIEWER_TOKEN: z.string().min(16, 'STATIC_VIEWER_TOKEN 至少 16 位').default('esd-static-viewer-token-2026'),
  /** 仓库内固定账号口令（静态模式使用；jwt 模式忽略） */
  ADMIN_USER: z.string().min(1).default('admin'),
  /** 仅 AUTH_MODE=jwt 时必填：库内用户播种口令 */
  ADMIN_PASSWORD: blankAsUndefined(z.string().min(8, 'ADMIN_PASSWORD 至少 8 位').optional()),
  VIEWER_USER: z.string().min(1).default('viewer'),
  VIEWER_PASSWORD: blankAsUndefined(z.string().min(8, 'VIEWER_PASSWORD 至少 8 位').default('View@Screen2026')),
  /** 仅 AUTH_MODE=jwt 时必填：访问令牌签名密钥 */
  JWT_ACCESS_SECRET: blankAsUndefined(z.string().min(32, 'JWT_ACCESS_SECRET 至少 32 位').optional()),
  /** 兼容旧配置保留：当前代码未使用（刷新令牌走随机串 + SHA256 存储），可选；若填写仍要求 ≥32 位 */
  JWT_REFRESH_SECRET: blankAsUndefined(z.string().min(32, 'JWT_REFRESH_SECRET 至少 32 位').optional()),

  UPSTREAM_MODE: z.enum(['mock', 'http', 'mqtt']).default('mock'),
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
  /** 点位详情趋势缓冲容量（点/点位），纯内存不落库；覆盖时长 = 容量 × 实际帧间隔，随推送节奏变化 */
  TREND_BUFFER_SIZE: z.coerce.number().int().min(60).max(100_000).default(14_400),
  /** 单次历史查询最多返回条数，与桌面工具口径一致 */
  HISTORY_MAX_ROWS: z.coerce.number().int().min(100).max(20_000).default(5000),

  /* ---- MQTT 直连第三方 Broker（仅 UPSTREAM_MODE=mqtt 生效，绕开 demo 的 FastAPI 透传桥）---- */
  /** 完整连接串，如 mqtt://192.168.244.135:1883；不要填 http:// 前缀 */
  MQTT_URL: z.string().optional(),
  MQTT_USERNAME: z.string().optional(),
  MQTT_PASSWORD: z.string().optional(),
  /** MQTT 连接 ClientID；同 Broker 上重复会被顶掉，故实际连接时再拼随机后缀 */
  MQTT_CLIENT_ID: z.string().default('esd-web-screen'),
  /** 设备上报主题（大屏订阅）：SensorData / SensorStat / AnalogIoState / 各 Ret */
  MQTT_TOPIC_DATA: z.string().default('esd/sensor/data'),
  /** 命令主题（大屏发布）：analogIoBindingsGet / sensorConfigGet 等 */
  MQTT_TOPIC_COMMAND: z.string().default('esd/sensor/command'),
  /** 业务设备标识，写入每条发布消息的 machineId（与 ClientID 是两回事） */
  MQTT_MACHINE_ID: z.string().default('machine-001'),
  MQTT_QOS: z.coerce.number().int().min(0).max(2).default(0),
  MQTT_RECONNECT_MS: z.coerce.number().int().min(1000).default(5000),
  /** 每点位历史环形缓冲容量（点）；第三方不存历史，重启即清 */
  MQTT_HISTORY_MAX: z.coerce.number().int().min(60).max(100_000).default(5000),
  /**
   * 历史采样落库间隔（ms）。MQTT 第三方不存历史，本系统按这个间隔把每个点位的当前值写一条到库，
   * 供「历史回放」跨重启 / 跨天查询；采集 2Hz 但没必要 2Hz 存库（一天会到百万行）。设 0 关闭落库。
   */
  HISTORY_PERSIST_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(5000),
  /** 历史采样保留天数：每次启动 + 每小时清一次更早的数据 */
  HISTORY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  /** DO 绑定关系刷新周期（ms）：设备会改绑定，定期重问 analogIoBindingsGet */
  MQTT_BINDINGS_REFRESH_MS: z.coerce.number().int().min(1000).default(60000),
  /** 电压取值字段：elec=处理后值（默认）/ elecO=原始值 / field=电场值 */
  MQTT_VOLTAGE_FIELD: z.enum(['elec', 'elecO', 'field']).default('elec'),
  /** 电压换算系数：第三方若以 kV 上报，填 1000 换算成 V（大屏阈值按 V 判级） */
  MQTT_VOLTAGE_SCALE: z.coerce.number().default(1),
  /** 工艺参数落盘文件名（相对 DATA_DIR，也可写绝对路径）；MQTT 模式无参数接口，本地即权威源 */
  MQTT_PARAMS_FILE: z.string().default('mqtt-params.json'),
  /** MQTT 原始报文日志（溯源用）：auto=非生产开 / on=强制开 / off=关 */
  MQTT_RAW_LOG: z.enum(['auto', 'on', 'off']).default('auto'),
  /** 原始报文日志文件名（相对 DATA_DIR，也可写绝对路径） */
  MQTT_RAW_LOG_FILE: z.string().default('mqtt-raw.log'),
  /** 单个日志文件上限字节数，超过即轮转（默认 20MB） */
  MQTT_RAW_LOG_MAX_BYTES: z.coerce.number().int().min(65_536).default(20_000_000),
  /** 轮转保留份数（mqtt-raw.log.1 … .N） */
  MQTT_RAW_LOG_KEEP: z.coerce.number().int().min(1).max(50).default(5),
  /** 单条报文最多记录多少字节，超出截断并标记 truncated */
  MQTT_RAW_LOG_MAX_PAYLOAD: z.coerce.number().int().min(256).default(4096),
  /** 一个点位超过该时长没有 SensorData 就判离线（ms） */
  MQTT_ONLINE_TIMEOUT_MS: z.coerce.number().int().min(5000).default(12000),
  /** 整机停报降级：同一采集程序（machineId）超过该时长没有任何点位上报，则该程序整组点位提前判离线（ms），
   *  不必逐点位等满单机超时；须大于常规帧间隔、小于 MQTT_ONLINE_TIMEOUT_MS 才生效 */
  MQTT_MACHINE_SILENT_MS: z.coerce.number().int().min(2000).default(10000),
  /** AnalogIoState 每 200ms 上报，超过该时长没有新帧视为 IO 状态未知（ms） */
  MQTT_IO_STALE_MS: z.coerce.number().int().min(1000).default(5000),
  /** 风机 DO 写命令等待设备回执 analogIoWriteRet 的超时（ms）：超时按「未执行」处理，
   *  避免网关未实现该命令时大屏误报「已下发成功」 */
  MQTT_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(300).max(30000).default(3000),
  /** 风机写 DO 的请求 msgType：第三方若要求别的命名，改这里即可，不用动代码 */
  MQTT_CMD_WRITE_MSGTYPE: z.string().default('analogIoWrite'),
  /** 对应的回执 msgType（设备发布到数据主题） */
  MQTT_CMD_WRITE_ACK_MSGTYPE: z.string().default('analogIoWriteRet'),

  DB_DRIVER: z.enum(['mysql', 'memory']).default('memory'),
  /** 连接串：mysql://user:pass@host:3306/db（驱动选 mysql 时必须是 mysql:// 前缀） */
  DATABASE_URL: z.string().optional(),
  DB_SSL: z.enum(['true', 'false']).default('false'),
  /** 数据目录：用户/告警/审计/链路配置/工艺参数都落这里。相对路径按进程工作目录解析；
   *  默认 ./data —— 容器内工作目录是 /app，等价于原来的 /app/data（与 compose 数据卷一致），
   *  同时让「源码直跑」无需 root 也能建目录 */
  DATA_DIR: z.string().default('./data'),
}).superRefine((v, ctx) => {
  // jwt 模式才需要库内账号口令与签名密钥；static 模式不读它们，避免无用配置卡住启动
  if (v.AUTH_MODE === 'jwt') {
    if (!v.ADMIN_PASSWORD) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ADMIN_PASSWORD'], message: 'AUTH_MODE=jwt 时必须配置 ADMIN_PASSWORD（≥8 位）' });
    }
    if (!v.JWT_ACCESS_SECRET) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['JWT_ACCESS_SECRET'], message: 'AUTH_MODE=jwt 时必须配置 JWT_ACCESS_SECRET（≥32 位）' });
    }
  }
  if (v.AUTH_MODE === 'static' && v.STATIC_ADMIN_TOKEN === v.STATIC_VIEWER_TOKEN) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['STATIC_VIEWER_TOKEN'], message: 'STATIC_ADMIN_TOKEN 与 STATIC_VIEWER_TOKEN 不能相同' });
  }
  if (v.UPSTREAM_MODE === 'http') {
    if (!v.UPSTREAM_BASE_URL) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['UPSTREAM_BASE_URL'], message: 'http 模式必须配置 UPSTREAM_BASE_URL' });
    if (!v.UPSTREAM_TOKEN) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['UPSTREAM_TOKEN'], message: 'http 模式必须配置 UPSTREAM_TOKEN' });
  }
  if (v.UPSTREAM_MODE === 'mqtt') {
    if (!v.MQTT_URL) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MQTT_URL'], message: 'mqtt 模式必须配置 MQTT_URL（如 mqtt://192.168.244.135:1883）' });
    else if (!/^mqtts?:\/\//.test(v.MQTT_URL)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['MQTT_URL'], message: 'MQTT_URL 必须以 mqtt:// 或 mqtts:// 开头，不能带 http:// 前缀' });
    }
  }
  if (v.DB_DRIVER === 'mysql') {
    if (!v.DATABASE_URL) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['DATABASE_URL'], message: 'mysql 驱动必须配置 DATABASE_URL（如 mysql://user:pass@10.0.0.5:3306/esd_screen）' });
    } else if (!v.DATABASE_URL.startsWith('mysql://')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['DATABASE_URL'], message: 'DB_DRIVER=mysql 时 DATABASE_URL 必须以 mysql:// 开头' });
    }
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
