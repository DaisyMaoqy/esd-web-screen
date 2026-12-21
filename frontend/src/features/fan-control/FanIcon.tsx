import type { FanStatus } from '../../types/domain.js';

interface Props {
  status: FanStatus;
  label?: string;
}

/**
 * 风机矢量图标（对齐原型《静电监控系统大屏(1).html》内联 SVG）：
 * 三态由外层 `.orbit.fan-*` 类控制动效与配色：
 *  run  = 报警运行，叶片转动 + 红色辉光
 *  stop = 正常待机，叶片静止半透明
 *  fault= 无值/离线停机，整图置灰静止
 * 用 SVG 而非位图 GIF，任意缩放不出现马赛克/锯齿。
 */
export function FanIcon({ status, label }: Props) {
  return (
    <svg className="fan-svg" viewBox="0 0 64 64" role="img" aria-label={label ? `风机${label}` : '风机'}>
      <circle cx="32" cy="32" r="26" />
      <g className="fan-blades">
        <path d="M30 27C21 21 21 11 28 8c7-1 10 8 6 18z" fill="#dff6ff" stroke="none" />
        <path d="M30 27C21 21 21 11 28 8c7-1 10 8 6 18z" fill="#dff6ff" stroke="none" transform="rotate(120 32 32)" />
        <path d="M30 27C21 21 21 11 28 8c7-1 10 8 6 18z" fill="#dff6ff" stroke="none" transform="rotate(240 32 32)" />
        {/* 公转参照点：随叶片一起转，让转动方向与速度一眼可辨 */}
        <circle cx="26" cy="13" r="1.7" fill="#ffffff" stroke="none" />
      </g>
      <circle cx="32" cy="32" r="4.5" fill="#eafaff" stroke="none" />
    </svg>
  );
}
