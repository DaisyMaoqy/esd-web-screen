import { useMemo, useState } from 'react';
import type { LevelConfig } from '../../types/domain.js';

/** 轻量 SVG 趋势图：不引入图表库，配色/自适应量程/悬停提示对齐桌面工具 ECharts 口径 */
interface Pt { t: string; v: number }
interface Props { points: Pt[]; levels?: LevelConfig | null; cursor?: number | null }

const W = 960, H = 260, L = 62, R = 16, T = 16, B = 26;
const LV_COLOR = ['#00d9ff', '#ffd23f', '#ff9f40', '#ff6273'];
const fmtTime = (t: string): string => {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? t : d.toLocaleTimeString('zh-CN', { hour12: false });
};
const signed = (v: number): string => `${v > 0 ? '+' : ''}${Math.round(v).toLocaleString('en-US')}`;
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

export function TrendChart({ points, levels, cursor = null }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const c = useMemo(() => {
    const vals = points.map(p => p.v);
    const maxV = Math.max(0, ...vals), minV = Math.min(0, ...vals);
    let step = 300;
    while ((Math.max(maxV, step) + Math.abs(Math.min(minV, 0))) / step > 8) step += 300;
    const topV = Math.ceil(Math.max(maxV, step) / step) * step;
    const bottomV = Math.floor(Math.min(minV, 0) / step) * step;
    const ticks: number[] = [];
    for (let v = bottomV; v <= topV + 1; v += step) ticks.push(v);
    return { topV, bottomV, ticks };
  }, [points]);

  const n = points.length;
  const x = (i: number): number => L + (n <= 1 ? 0 : (i / (n - 1)) * (W - L - R));
  const y = (v: number): number => T + ((c.topV - v) / (c.topV - c.bottomV || 1)) * (H - T - B);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const area = n ? `${line} L${x(n - 1).toFixed(1)},${(H - B).toFixed(1)} L${x(0).toFixed(1)},${(H - B).toFixed(1)} Z` : '';
  // 采样点不足 5 个时去重，避免多个刻度文字重叠在同一位置
  const xLabels = n ? [...new Set([0, 1, 2, 3, 4].map(k => Math.round((k * (n - 1)) / 4)))]
    .map(i => ({ i, text: fmtTime(points[i].t) })) : [];
  const marks = levels
    ? [levels.level1, levels.level2, levels.level3].flatMap(v => [v, -v])
      .filter(v => v >= c.bottomV && v <= c.topV)
    : [];
  const activeIdx = hover ?? (cursor !== null && cursor < n ? cursor : null);
  const hp = activeIdx !== null && activeIdx < n ? points[activeIdx] : null;

  return (
    <div className="trend-chart" onMouseLeave={() => setHover(null)}
      onMouseMove={e => {
        if (!n) return;
        const box = e.currentTarget.getBoundingClientRect();
        const px = ((e.clientX - box.left) / box.width) * W;
        setHover(clamp(Math.round(((px - L) / (W - L - R)) * (n - 1)), 0, n - 1));
      }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="tc-svg">
        <defs>
          <linearGradient id="tcArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(0,217,255,.28)" />
            <stop offset="100%" stopColor="rgba(0,217,255,.02)" />
          </linearGradient>
        </defs>
        {c.ticks.map(v => (
          <line key={v} x1={L} x2={W - R} y1={y(v)} y2={y(v)}
            stroke="rgba(30,134,201,.18)" strokeWidth="1" />
        ))}
        {marks.map((v, i) => (
          <line key={`m${i}`} x1={L} x2={W - R} y1={y(v)} y2={y(v)}
            stroke="rgba(125,211,252,.22)" strokeWidth="1" strokeDasharray="5 5" />
        ))}
        {n > 0 && <><path d={area} fill="url(#tcArea)" /><path d={line} fill="none"
          stroke="#00d9ff" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /></>}
        {hp && activeIdx !== null && <>
          <line x1={x(activeIdx)} x2={x(activeIdx)} y1={T} y2={H - B}
            stroke="rgba(0,217,255,.35)" strokeWidth="1" strokeDasharray="4 4" />
          <circle cx={x(activeIdx)} cy={y(hp.v)} r="4" fill="#00d9ff" stroke="#04162a" strokeWidth="2" />
        </>}
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} stroke="#1d5b9e" strokeWidth="1" />
      </svg>
      {c.ticks.map(v => (
        <span key={`y${v}`} className="tc-ytick" style={{ top: `${(y(v) / H) * 100}%` }}>
          {v.toLocaleString('en-US')}
        </span>
      ))}
      {xLabels.map((l, k) => (
        <span key={`x${k}`} className="tc-xtick" style={{ left: `${(x(l.i) / W) * 100}%` }}>{l.text}</span>
      ))}
      {hp && activeIdx !== null && (
        <div className="tc-tip" style={{
          left: `${clamp((x(activeIdx) / W) * 100, 10, 88)}%`,
          top: `${clamp((y(hp.v) / H) * 100, 12, 78)}%`,
        }}>
          {fmtTime(hp.t)}<br />静电压 <b>{signed(hp.v)} V</b>
        </div>
      )}
      {!n && <div className="tc-empty">暂无趋势数据，等待第三方快照推送</div>}
    </div>
  );
}

export const GAUGE_LEVEL_COLOR = LV_COLOR;
