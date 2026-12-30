import type { ScreenSnapshot, PointSnapshot, Reading } from '../../types/domain.js';
import { VALUE_COLOR, signedV, valueLevel, STATUS_TEXT, sinceText } from '../../core/format.js';
import { SHOW_HELP_TEXT, LOCKED_TEXT } from '../../core/uiFlags.js';
import { useMarquee } from '../../core/useMarquee.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  /** 未登录：不展示任何点位行，只给「系统未启用」占位 */
  locked?: boolean;
  /** 点行打开点位详情（同卡片）；没有可定位的点位时不响应 */
  onOpenDetail?: (id: string) => void;
}

export function RealtimeTable({ snapshot, locked = false, onOpenDetail }: Props) {
  const points = locked ? [] : snapshot?.points ?? [];
  const cfg = snapshot?.legend ?? { level1: 500, level2: 1000, level3: 1500 };
  const marquee = useMarquee();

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

  /**
   * 这张表只放「有实时数据」的点位：已离线的点位从列表里摘掉（旧电压留在表里容易被当成实时值），
   * 离线名单转到表头的高亮提示 + 右侧「点位离线消息」表里，信息不丢、也不再污染实时数据。
   */
  const online: Reading[] = [];
  const offlinePoints: PointSnapshot[] = [];
  for (const r of locked ? [] : snapshot?.readings ?? []) {
    const pid = resolvePointId(r.pointId, r.point);
    const pt = pid ? points.find(p => p.id === pid) : undefined;
    if (pt && !pt.online) { if (!offlinePoints.some(o => o.id === pt.id)) offlinePoints.push(pt); }
    else online.push(r);
  }

  /** clone = 跑马灯复制出来的那份行：能点，但不进 Tab 序、不重复播报 */
  const buildRows = (clone: boolean) => {
    if (online.length === 0) {
      return <tr><td colSpan={6} className="tbl-empty">{locked ? LOCKED_TEXT : offlinePoints.length > 0 ? '当前没有在线点位的数据，离线点位见右侧「点位离线消息」' : '暂无实时数据'}</td></tr>;
    }
    return online.map(r => {
      const lv = r.level ?? valueLevel(r.valueV, cfg);
      const pid = onOpenDetail ? resolvePointId(r.pointId, r.point) : null;
      const open = pid ? () => onOpenDetail?.(pid) : undefined;
      // 行 key 用稳定 pointId（缺省回退 r.id）：点位行固定不重建，每帧只更新数值/温湿度/状态，不上下挪动
      const rowKey = `${clone ? 'c-' : ''}${pid ?? r.id}`;
      return (
        <tr key={rowKey} className={pid ? 'row-link' : undefined}
          data-row={pid ?? undefined}
          title={pid ? `点击查看 ${r.area} · ${r.point} 点位详情` : undefined}
          role={pid && !clone ? 'button' : undefined}
          tabIndex={pid && !clone ? 0 : undefined}
          onClick={open}
          onKeyDown={pid && !clone ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenDetail?.(pid); } } : undefined}>
          <td>{r.area}</td>
          <td>{r.point}{r.simulated && <span className="row-sim" title="模拟模式演示值">模拟</span>}</td>
          <td className={`num ${VALUE_COLOR[lv]}`}>{signedV(r.valueV)}</td>
          <td className={lv === 0 ? 'st-normal' : `st-${lv}`}>{STATUS_TEXT[lv]}</td>
          <td className="temp">{r.temperature !== '--' && r.humidity !== '--' ? `${r.temperature} / ${r.humidity}` : '--'}</td>
          <td>{r.time}</td>
        </tr>
      );
    });
  };

  const offlineHint = offlinePoints.length === 0 ? null : (
    <span className="tbl-off-chip" title={offlinePoints.map(p => `${p.area} · ${p.name}（最后上报 ${sinceText(p.updatedAt)}）`).join('\n')}>
      离线 {offlinePoints.length}
      {offlinePoints.length === 1 && ` · ${offlinePoints[0].name}`}
      {` · ${sinceText(offlinePoints[0].updatedAt)}`}
    </span>
  );

  return (
    <div className="panel tbl-panel">
      <div className="p-head">
        <span className="tri" /><h2>实时点位静电数据</h2>
        <span className="en">{SHOW_HELP_TEXT ? '数据实时刷新 · 每个点位显示最新一条 · 点行查看详情' : '点行查看详情'}</span>
        {offlineHint}
      </div>
      <div className="tbl-wrap" ref={marquee.boxRef} onMouseEnter={marquee.onMouseEnter} onMouseLeave={marquee.onMouseLeave}>
        <table>
          <colgroup>
            <col style={{ width: '14%' }} /><col style={{ width: '28%' }} /><col style={{ width: '20%' }} />
            <col style={{ width: '9%' }} /><col style={{ width: '13%' }} /><col style={{ width: '16%' }} />
          </colgroup>
          <thead><tr><th>厂区</th><th>点位名称</th><th>静电电压(V)</th><th>状态</th><th>温湿度</th><th>时间</th></tr></thead>
          <tbody ref={marquee.bodyRef}>{buildRows(false)}</tbody>
          {marquee.loop && <tbody className="grid-clone" aria-hidden="true">{buildRows(true)}</tbody>}
        </table>
      </div>
    </div>
  );
}
