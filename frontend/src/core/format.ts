import type { AlarmLevel, FanStatus, LevelConfig } from '../types/domain.js';

/** 风机三态样式类：run=报警运行 / stop=正常待机 / fault=无值停机（图标用内联 SVG，矢量无马赛克） */
export const FAN_STATE_CLASS: Record<FanStatus, string> = {
  run: 'fan-run', stop: 'fan-stop', fault: 'fan-fault', unconfigured: 'fan-none',
};
export const LEVEL_CLASS: Record<AlarmLevel, string> = { 0: 'lv-none', 1: 'lv-1', 2: 'lv-2', 3: 'lv-3' };
export const FAN_VALUE_CLASS: Record<FanStatus, string> = { run: 'fv-run', stop: 'fv-stop', fault: 'fv-fault', unconfigured: 'fv-none' };

/**
 * 静电压显示口径（对齐 esd-screen-monitor 的 detail.js / ticker.js / wps3 卡片）：
 * 单位为 V（后端 fieldV/valueV 已是伏特，不再做 kV→V 换算或 v/m 显示）；
 * 正数显式带 +，负数保留 -，0 不带符号；报警判级一律按绝对值 |V|。
 */
export const signedVoltage = (v: number, digits = 0): string => {
  const r = Number(v.toFixed(digits));
  return `${r > 0 ? '+' : ''}${digits ? r.toFixed(digits) : String(r)}`;
};
/** 卡片大号读数：保留一位小数，如 -204.3V / +82.7V */
export const cardVoltageText = (v: number): string => signedVoltage(v, 1);
/** 表格读数：一位小数，表头已标注 (V) */
export const signedV = (v: number): string => signedVoltage(v, 1);
/** 峰值等绝对值统计：千分位、无正负号 */
export const peakVText = (v: number): string => Math.round(Math.abs(v)).toLocaleString('en-US');

export function valueLevel(v: number, cfg: LevelConfig): AlarmLevel {  const a = Math.abs(v);
  if (a >= cfg.level3) return 3;
  if (a >= cfg.level2) return 2;
  if (a >= cfg.level1) return 1;
  return 0;
}
export const VALUE_COLOR: Record<AlarmLevel, string> = {
  0: 'v-blue', 1: 'v-yellow', 2: 'v-orange', 3: 'v-red',
};
export const STATUS_TEXT: Record<AlarmLevel, string> = { 0: '正常', 1: '一级', 2: '二级', 3: '三级' };

/** 秒数 → 「多久以前」文案，按长短自动换单位（刚刚 / 秒 / 分钟 / 小时 / 天） */
const agoWord = (s: number): string => {
  if (s < 1) return '刚刚';
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  return `${Math.round(s / 86400)} 天前`;
};

/**
 * 「多久以前」的短文案（离线点位的最后上报时间用）：**入参是时间戳**。
 * 传 ISO 串或毫秒时间戳都可以；解析不出来就回 '—'，不让界面出现 NaN。
 */
export function sinceText(at: string | number | null | undefined, now = Date.now()): string {
  if (at === null || at === undefined || at === '') return '—';
  const t = typeof at === 'number' ? at : Date.parse(at);
  if (!Number.isFinite(t)) return '—';
  return agoWord(Math.max(0, Math.round((now - t) / 1000)));
}

/**
 * 「多久以前」的短文案（最后更新距今时长用）：**入参是时长毫秒**，不是时间戳。
 * 与 sinceText 严格区分——把时长当时间戳算会跑出「20809 天前」这种 1970 年的结果。
 */
export function durationText(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  return agoWord(Math.max(0, Math.round(ms / 1000)));
}

/** 时间戳/ISO → 当天钟点（HH:MM:SS），给「最后上报时刻」这类单元格用；解析不出来回 '--' */
export function clockOf(at: string | number | null | undefined): string {
  if (at === null || at === undefined || at === '') return '--';
  const t = typeof at === 'number' ? at : Date.parse(at);
  if (!Number.isFinite(t)) return '--';
  return new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
}
