import fanRun from '../assets/fan/fan-run.gif';
import fanStop from '../assets/fan/fan-stop.gif';
import type { AlarmLevel, FanStatus, LevelConfig } from '../types/domain.js';

/**
 * 风机三态 GIF：
 *  run  = 报警运行（GIF 变红并转动）
 *  stop = 正常待机（静态不转）
 *  fault= 无值/离线停机（图案置灰，复用停止素材去色）
 */
export const FAN_GIF: Record<FanStatus, string> = { run: fanRun, stop: fanStop, fault: fanStop };
export const FAN_STATE_CLASS: Record<FanStatus, string> = {
  run: 'fan-run', stop: 'fan-stop', fault: 'fan-fault',
};
export const LEVEL_CLASS: Record<AlarmLevel, string> = { 0: 'lv-none', 1: 'lv-1', 2: 'lv-2', 3: 'lv-3' };
export const FAN_VALUE_CLASS: Record<FanStatus, string> = { run: 'fv-run', stop: 'fv-stop', fault: 'fv-fault' };

/**
 * 静电压显示口径（对齐 esd-screen-monitor 的 detail.js / ticker.js / wps3 卡片）：
 * 单位为 V（后端 fieldV/valueV 已是伏特，不再做 kV→V 换算或 v/m 显示）；
 * 正数显式带 +，负数保留 -，0 不带符号；报警判级一律按绝对值 |V|。
 */
export const signedVoltage = (v: number, digits = 0): string => {
  const r = Number(v.toFixed(digits));
  return `${r > 0 ? '+' : ''}${digits ? r.toFixed(digits) : String(r)}`;
};
/** 卡片大号读数：整数 V，如 -204V / +823V */
export const cardVoltageText = (v: number): string => signedVoltage(v);
/** 表格读数：一位小数，表头已标注 (V) */
export const signedV = (v: number): string => signedVoltage(v, 1);
/** 峰值等绝对值统计：千分位、无正负号 */
export const peakVText = (v: number): string => Math.round(Math.abs(v)).toLocaleString('en-US');

export function valueLevel(v: number, cfg: LevelConfig): AlarmLevel {
  const a = Math.abs(v);
  if (a >= cfg.level3) return 3;
  if (a >= cfg.level2) return 2;
  if (a >= cfg.level1) return 1;
  return 0;
}
export const VALUE_COLOR: Record<AlarmLevel, string> = {
  0: 'v-blue', 1: 'v-yellow', 2: 'v-orange', 3: 'v-red',
};
export const STATUS_TEXT: Record<AlarmLevel, string> = { 0: '正常', 1: '一级', 2: '二级', 3: '三级' };
