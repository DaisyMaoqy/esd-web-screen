import type { ScreenSnapshot } from '../../types/domain.js';
import { VALUE_COLOR, signedV, valueLevel, STATUS_TEXT } from '../../core/format.js';
import { SHOW_HELP_TEXT } from '../../core/uiFlags.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  /** 点行打开点位详情（同卡片）；没有可定位的点位时不响应 */
  onOpenDetail?: (id: string) => void;
}

export function RealtimeTable({ snapshot, onOpenDetail }: Props) {
  const rows = snapshot?.readings ?? [];
  const points = snapshot?.points ?? [];
  const cfg = snapshot?.legend ?? { level1: 500, level2: 1000, level3: 1500 };

  /**
   * 行 → 点位主键：
   * 优先用后端透传的 pointId；上游没给时按点位名回退匹配，且只在与唯一一个点位同名时才认，
   * 避免同名点位（不同机器各有一个 "1"）点错详情。
   */
  const resolvePointId = (pointId: string | undefined, name: string): string | null => {
    if (pointId && points.some(p => p.id === pointId)) return pointId;
    const same = points.filter(p => p.name === name);
    return same.length === 1 ? same[0].id : null;
  };

  return (
    <div className="panel tbl-panel">
      <div className="p-head"><span className="tri" /><h2>实时点位静电数据</h2><span className="en">{SHOW_HELP_TEXT ? '数据实时刷新 · 每个点位显示最新一条 · 点行查看详情' : '点行查看详情'}</span></div>
      <div className="tbl-wrap">
        <table>
          <thead><tr><th>厂区</th><th>点位名称</th><th>静电电压(V)</th><th>状态</th><th>温湿度</th><th>时间</th></tr></thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={6} className="tbl-empty">暂无实时数据</td></tr>
            )}
            {rows.map(r => {
              const lv = r.level ?? valueLevel(r.valueV, cfg);
              const pid = onOpenDetail ? resolvePointId(r.pointId, r.point) : null;
              return (
                <tr key={r.id} className={pid ? 'row-link' : undefined}
                  title={pid ? `点击查看 ${r.area} · ${r.point} 点位详情` : undefined}
                  role={pid ? 'button' : undefined}
                  tabIndex={pid ? 0 : undefined}
                  onClick={pid ? () => onOpenDetail?.(pid) : undefined}
                  onKeyDown={pid ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenDetail?.(pid); } } : undefined}>
                  <td>{r.area}</td><td>{r.point}{r.simulated && <span className="row-sim" title="模拟模式演示值">模拟</span>}</td>
                  <td className={`num ${VALUE_COLOR[lv]}`}>{signedV(r.valueV)}</td>
                  <td className={lv === 0 ? 'st-normal' : `st-${lv}`}>{STATUS_TEXT[lv]}</td>
                  <td className="temp">{r.temperature !== '--' && r.humidity !== '--' ? `${r.temperature} / ${r.humidity}` : '--'}</td>
                  <td>{r.time}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
