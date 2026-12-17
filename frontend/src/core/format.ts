import fanRun from '../assets/fan/fan-run.gif';
import fanStop from '../assets/fan/fan-stop.gif';
import fanFault from '../assets/fan/fan-fault.gif';
import type { AlarmLevel, FanStatus, LevelConfig } from '../types/domain.js';

/** 风机工况 GIF：三态素材随后端 fanStatus 切换 */
export const FAN_GIF: Record<FanStatus, string> = { run: fanRun, stop: fanStop, fault: fanFault };
export const FAN_STATE_CLASS: Record<FanStatus, string> = {
  run: 'fan-run', stop: 'fan-stop', fault: 'fan-fault',
};
export const LEVEL_CLASS: Record<AlarmLevel, string> = { 0: 'lv-none', 1: 'lv-1', 2: 'lv-2', 3: 'lv-3' };
export const FAN_VALUE_CLASS: Record<FanStatus, string> = { run: 'fv-run', stop: 'fv-stop', fault: 'fv-fault' };

/** 卡片电场值沿用原型口径（v/m，四位小数）；底部表格用 V */
export const fieldCardText = (v: number): string => `${v >= 0 ? '+' : ''}${(v / 1000).toFixed(4)}`;
export const signedV = (v: number): string => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;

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
