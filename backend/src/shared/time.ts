/**
 * 业务时间工具（统一按北京时间 UTC+8）。
 *
 * 背景：部署的后端跑在 Docker 里（node:alpine 默认 UTC），而上位机 MQTT 报文里的 `datetime`
 * 是不带时区的北京时间串（如 `2026-12-23T12:01:03.034`）。直接 `Date.parse` 会按「进程所在时区」
 * 解释，容器是 UTC 时就凭空差 8 小时；反过来用 `getHours()/toLocaleTimeString()` 拼「HH:mm:ss」
 * 也会输出 UTC 钟面。所以后端所有时间解析/展示都走这里，不依赖服务器时区，本地与部署一致。
 */
const BIZ_OFFSET_MS = 8 * 3_600_000;
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 时刻 → 北京时间「HH:mm:ss」（不依赖服务器时区） */
export function clockCN(at: Date | number | string = Date.now()): string {
  const ms = typeof at === 'number' ? at : typeof at === 'string' ? Date.parse(at) : at.getTime();
  if (!Number.isFinite(ms)) return '--:--:--';
  const bj = new Date(ms + BIZ_OFFSET_MS);
  return `${pad2(bj.getUTCHours())}:${pad2(bj.getUTCMinutes())}:${pad2(bj.getUTCSeconds())}`;
}

/**
 * 业务时间串 → 毫秒时间戳（解析失败返回 NaN）。
 * - 带时区（`Z` / `±hh:mm`）或含 GMT/UTC 字样的按原样解析；
 * - 不带时区的（`2026-12-23T12:01:03.034`、`2026-12-23 12:01:03`、`2026-12-23`）一律按北京时间（+08:00）解释；
 * - 纯数字按秒（10 位）或毫秒（13 位）时间戳处理。
 */
export function parseBizTime(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  const s = String(value ?? '').trim();
  if (!s) return NaN;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return s.length <= 10 ? n * 1000 : n;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return Date.parse(`${s}T00:00:00+08:00`);
  // 无时区后缀的日期时间：按北京时间补 +08:00，不能交给 Date.parse 按进程时区去猜
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(s)) {
    return Date.parse(`${s.replace(' ', 'T')}+08:00`);
  }
  return Date.parse(s);
}

/** 业务时间串 → ISO(UTC)；解析失败取当前时间（兜底与原 isoOf 一致） */
export function isoBizTime(value: unknown): string {
  const t = parseBizTime(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString();
}