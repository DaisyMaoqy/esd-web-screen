import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LevelConfig } from '../../types/domain.js';

/** 轻量 SVG 趋势图：不引入图表库，配色/自适应量程/悬停提示对齐桌面工具 ECharts 口径
 *
 *  自适应渲染：容器尺寸由 ResizeObserver 实测，坐标全部按真实像素计算（不再用固定
 *  viewBox + preserveAspectRatio="none" 拉伸），因此
 *    · 宽高怎么变，线宽/虚线/圆点都不会被压扁；
 *    · 刻度数量、左侧留白、时间标签按可用空间自动增减，标签永远落在画布内不被裁掉；
 *    · 点数远多于像素列时按列抽稀并保留每列的极值，尖峰不会被抹平。
 */
interface Pt { t: string; v: number }
interface Props { points: Pt[]; levels?: LevelConfig | null; cursor?: number | null; onSelect?: (index: number | null) => void }

const LV_COLOR = ['#00d9ff', '#ffd23f', '#ff9f40', '#ff6273'];
/** 取“好看”的刻度步长，避免出现 137/274 这种数值 */
const NICE_STEPS = [50, 100, 200, 250, 300, 500, 600, 1000, 1500, 2000, 3000, 5000, 10000, 20000];
const fmtTime = (t: string, withSeconds = true): string => {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return t;
  return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}) });
};
const signed = (v: number): string => `${v > 0 ? '+' : ''}${Math.round(v).toLocaleString('en-US')}`;
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

/** 容器尺寸（ResizeObserver 优先，老浏览器退化为窗口 resize） */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = (): void => {
      const w = Math.round(el.clientWidth);
      const h = Math.round(el.clientHeight);
      setSize(prev => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    read();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', read);
      return () => window.removeEventListener('resize', read);
    }
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, w: size.w, h: size.h };
}

export function TrendChart({ points, levels, cursor = null, onSelect }: Props) {
  const gid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { ref, w, h } = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = points.length;

  const W = Math.max(1, w);
  const H = Math.max(1, h);
  // 左边距随尺寸收缩（窄屏不浪费横向空间），上右下留够文字高度
  const L = W < 320 ? 34 : W < 520 ? 42 : 52;
  const R = 12;
  const T = 12;
  const B = 22;
  const plotW = Math.max(1, W - L - R);
  const plotH = Math.max(1, H - T - B);

  /** 量程与刻度：目标 3~6 条刻度线，随绘图高度自适应 */
  const scale = useMemo(() => {
    const vals = points.map(p => p.v);
    const rawMax = Math.max(0, ...vals);
    const rawMin = Math.min(0, ...vals);
    const target = clamp(Math.round(plotH / 46), 2, 6);
    const span = Math.max(100, rawMax - rawMin);
    let step = NICE_STEPS.find(s => span / s <= target) ?? Math.ceil(span / target / 1000) * 1000;
    if (!Number.isFinite(step) || step <= 0) step = 300;
    // 兜底：至少 3 条刻度线，否则继续细分
    while (plotH > 90 && step > NICE_STEPS[0] && (rawMax - rawMin) / step < 2 && rawMax - rawMin > 0) step = NICE_STEPS[NICE_STEPS.indexOf(step) - 1] ?? step / 2;
    const topV = Math.max(step, Math.ceil(rawMax / step) * step);
    const bottomV = Math.min(0, Math.floor(rawMin / step) * step);
    const ticks: number[] = [];
    for (let v = bottomV; v <= topV + step / 2; v += step) ticks.push(Math.round(v));
    return { topV, bottomV, ticks };
  }, [points, plotH]);

  const xAt = (i: number): number => L + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yAt = (v: number): number =>
    T + ((scale.topV - v) / (scale.topV - scale.bottomV || 1)) * plotH;

  /** 折线：点数远多于像素列时按列抽稀，每列保留最小/最大两点（按时间顺序），尖峰不丢 */
  const { line, area } = useMemo(() => {
    if (!n) return { line: '', area: '' };
    const cols = Math.max(40, Math.floor(plotW));
    let coords: Array<[number, number]>;
    if (n <= cols * 1.5) {
      coords = points.map((p, i) => [xAt(i), yAt(p.v)]);
    } else {
      coords = [];
      for (let b = 0; b < cols; b++) {
        const from = Math.floor((b * n) / cols);
        const to = Math.max(from + 1, Math.floor(((b + 1) * n) / cols));
        let loI = from, hiI = from;
        for (let i = from + 1; i < to; i++) {
          if (points[i].v < points[loI].v) loI = i;
          if (points[i].v > points[hiI].v) hiI = i;
        }
        const cx = xAt((from + to - 1) / 2);
        for (const i of (loI <= hiI ? [loI, hiI] : [hiI, loI])) coords.push([cx, yAt(points[i].v)]);
      }
    }
    const d = coords.map(([px, py], k) => `${k ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
    const base = T + plotH;
    const a = `${d} L${coords[coords.length - 1][0].toFixed(1)},${base.toFixed(1)} L${coords[0][0].toFixed(1)},${base.toFixed(1)} Z`;
    return { line: d, area: a };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, n, plotW, plotH, W, H, L, scale.topV, scale.bottomV]);

  /** 时间刻度：条数按宽度算，首末贴边，中间均分；文字宽度粗估后夹在画布内，不会被裁 */
  const xLabels = useMemo(() => {
    if (!n) return [] as Array<{ x: number; text: string }>;
    const withSeconds = plotW >= 460;
    const count = clamp(Math.floor(plotW / (withSeconds ? 120 : 84)), 2, 6);
    const anchors = new Set<number>();
    for (let k = 0; k < count; k++) anchors.add(count === 1 ? 0 : Math.round((k * (n - 1)) / (count - 1)));
    return [...anchors].map(i => {
      const text = fmtTime(points[i].t, withSeconds);
      // 10px 字号中文数字混排约 6px/字符，左右各留半个字宽，避免首末标签出界
      const half = (text.length * 6) / 2;
      return { x: clamp(xAt(i), L + half > W - R ? L : L + half, Math.max(L, W - R - half)), text };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, n, plotW, W, L]);

  const marks = useMemo(() => (levels
    ? [levels.level1, levels.level2, levels.level3].flatMap(v => [v, -v])
      .filter(v => v >= scale.bottomV && v <= scale.topV)
    : []), [levels, scale.bottomV, scale.topV]);

  const activeIdx = hover ?? (cursor !== null && cursor < n ? cursor : null);
  const hp = activeIdx !== null && activeIdx < n ? points[activeIdx] : null;
  const activeX = activeIdx !== null ? xAt(activeIdx) : 0;
  const activeY = hp ? yAt(hp.v) : 0;
  const flipTip = activeX > W * 0.68;

  return (
    <div className="trend-chart" ref={ref} onMouseLeave={() => { setHover(null); onSelect?.(null); }}
      onMouseMove={e => {
        if (!n) return;
        const box = e.currentTarget.getBoundingClientRect();
        const px = e.clientX - box.left;
        setHover(clamp(Math.round(((px - L) / plotW) * (n - 1)), 0, n - 1));
      }}
      onClick={e => {
        if (!n) return;
        const box = e.currentTarget.getBoundingClientRect();
        const px = e.clientX - box.left;
        onSelect?.(clamp(Math.round(((px - L) / plotW) * (n - 1)), 0, n - 1));
      }}>
      {w > 0 && h > 0 && (
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="tc-svg">
          <defs>
            <linearGradient id={`tcArea-${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(0,217,255,.28)" />
              <stop offset="100%" stopColor="rgba(0,217,255,.02)" />
            </linearGradient>
          </defs>
          {scale.ticks.map(v => (
            <g key={`g${v}`}>
              <line x1={L} x2={W - R} y1={yAt(v)} y2={yAt(v)} stroke="rgba(30,134,201,.18)" strokeWidth="1" />
              <text className="tc-ylabel" x={L - 6} y={yAt(v) + 3.5} textAnchor="end">
                {v.toLocaleString('en-US')}
              </text>
            </g>
          ))}
          {marks.map((v, i) => (
            <line key={`m${i}`} x1={L} x2={W - R} y1={yAt(v)} y2={yAt(v)}
              stroke="rgba(125,211,252,.22)" strokeWidth="1" strokeDasharray="5 5" />
          ))}
          {n > 0 && (
            <>
              <path d={area} fill={`url(#tcArea-${gid})`} />
              <path d={line} fill="none" stroke="#00d9ff" strokeWidth="2"
                strokeLinejoin="round" strokeLinecap="round" />
            </>
          )}
          {hp && activeIdx !== null && (
            <>
              <line x1={activeX} x2={activeX} y1={T} y2={T + plotH}
                stroke="rgba(0,217,255,.35)" strokeWidth="1" strokeDasharray="4 4" />
              <circle cx={activeX} cy={activeY} r="4" fill="#00d9ff" stroke="#04162a" strokeWidth="2" />
            </>
          )}
          <line x1={L} x2={W - R} y1={T + plotH} y2={T + plotH} stroke="#1d5b9e" strokeWidth="1" />
          {xLabels.map((l, k) => (
            <text key={`x${k}`} className="tc-xlabel" x={l.x} y={H - 6} textAnchor="middle">{l.text}</text>
          ))}
        </svg>
      )}
      {hp && activeIdx !== null && w > 0 && (
        <div className="tc-tip" style={{
          left: `${clamp(activeX, 8, W - 8)}px`,
          top: `${clamp(activeY, 24, H - 8)}px`,
          transform: flipTip ? 'translate(-100%,-118%)' : 'translate(-50%,-118%)',
        }}>
          {fmtTime(hp.t)}<br />静电压 <b>{signed(hp.v)} V</b>
        </div>
      )}
      {!n && <div className="tc-empty">暂无趋势数据</div>}
    </div>
  );
}

export const GAUGE_LEVEL_COLOR = LV_COLOR;
