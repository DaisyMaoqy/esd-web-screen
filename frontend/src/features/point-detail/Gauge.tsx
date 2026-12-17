import type { AlarmLevel } from '../../types/domain.js';
import { GAUGE_LEVEL_COLOR } from './TrendChart.js';

interface Props { value: number | null; level: AlarmLevel }

/** 半圆连续渐变仪表：色标/指针角度与桌面工具 detail-modal.html 一致（量程 ±3000 V） */
export function Gauge({ value, level }: Props) {
  const v = value ?? 0;
  const ang = Math.max(-90, Math.min(90, (v / 3000) * 90));
  const color = value === null ? '#94a3b8' : GAUGE_LEVEL_COLOR[level];
  return (
    <svg className="gauge-svg" viewBox="10 28 310 192" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id="rtArcGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#ff6273" /><stop offset="14.65%" stopColor="#ff9f40" />
          <stop offset="25%" stopColor="#ffd23f" /><stop offset="37.06%" stopColor="#00d9ff" />
          <stop offset="62.94%" stopColor="#00d9ff" /><stop offset="75%" stopColor="#ffd23f" />
          <stop offset="85.35%" stopColor="#ff9f40" /><stop offset="100%" stopColor="#ff6273" />
        </linearGradient>
      </defs>
      <path d="M 35 185 A 130 130 0 0 1 295 185" fill="none" stroke="#123a5e" strokeWidth="19" strokeLinecap="round" />
      <path d="M 35 185 A 130 130 0 0 1 295 185" fill="none" stroke="url(#rtArcGrad)" strokeWidth="14" strokeLinecap="round" />
      <g transform={`rotate(${ang},165,185)`}>
        <line x1="165" y1="185" x2="165" y2="65" stroke={color} strokeWidth="3.5" strokeLinecap="round" />
        <circle cx="165" cy="185" r="7" fill={color} />
      </g>
      <text x="24" y="207" fill="#7fa8d4" fontSize="12">−3000</text>
      <text x="158" y="42" fill="#7fa8d4" fontSize="12">0</text>
      <text x="276" y="207" fill="#7fa8d4" fontSize="12">+3000</text>
    </svg>
  );
}
