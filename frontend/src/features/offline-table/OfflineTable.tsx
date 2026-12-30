import type { PointSnapshot, ScreenSnapshot } from '../../types/domain.js';
import { LOCKED_TEXT } from '../../core/uiFlags.js';
import { clockOf, sinceText } from '../../core/format.js';
import { useMarquee } from '../../core/useMarquee.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  /** 未登录：不展示任何离线点位，只给「系统未启用」占位 */
  locked?: boolean;
  /** 点行打开点位详情（离线点位也能查最后上报与历史回放） */
  onOpenDetail?: (id: string) => void;
}

/**
 * 「点位离线消息」= **当前离线点位名单**（不再放离线瞬间的事件流水）。
 * 离线点位已从卡片区和实时表摘掉，这里是它们唯一的落点：
 * 一眼能看到谁离线、离线多久、最后上报时刻。按最后上报时间倒序（刚掉的排最上）。
 */
export function OfflineTable({ snapshot, locked = false, onOpenDetail }: Props) {
  const points = locked ? [] : snapshot?.points ?? [];
  const stamp = (p: PointSnapshot): number => Date.parse(p.updatedAt) || 0;
  const offline: PointSnapshot[] = points.filter(p => !p.online).sort((a, b) => stamp(b) - stamp(a));
  const marquee = useMarquee();

  const buildRows = (clone: boolean) => {
    if (offline.length === 0) {
      return <tr><td colSpan={4} className="tbl-empty">{locked ? LOCKED_TEXT : '暂无离线点位，所有点位在线'}</td></tr>;
    }
    return offline.map(p => {
      const open = onOpenDetail ? () => onOpenDetail?.(p.id) : undefined;
      return (
        <tr key={`${clone ? 'c-' : ''}${p.id}`} className={open ? 'row-link' : undefined}
          data-row={p.id}
          title={open ? `点击查看 ${p.area} · ${p.name} 点位详情` : undefined}
          onClick={open}>
          <td>{p.area}</td>
          <td>{p.name}</td>
          <td className="st-off">离线 · {sinceText(p.updatedAt)}</td>
          <td>{clockOf(p.updatedAt)}</td>
        </tr>
      );
    });
  };

  return (
    <div className="panel tbl-panel">
      <div className="p-head">
        <span className="tri" /><h2>点位离线消息</h2>
        <span className="en">{offline.length > 0 ? `当前离线 ${offline.length}` : '全部在线'}</span>
      </div>
      <div className="tbl-wrap" ref={marquee.boxRef} onMouseEnter={marquee.onMouseEnter} onMouseLeave={marquee.onMouseLeave}>
        <table>
          <colgroup>
            <col style={{ width: '20%' }} /><col style={{ width: '30%' }} /><col style={{ width: '28%' }} /><col style={{ width: '22%' }} />
          </colgroup>
          <thead><tr><th>厂区</th><th>点位名称</th><th>状态</th><th>最后上报</th></tr></thead>
          <tbody ref={marquee.bodyRef}>{buildRows(false)}</tbody>
          {marquee.loop && <tbody className="grid-clone" aria-hidden="true">{buildRows(true)}</tbody>}
        </table>
      </div>
    </div>
  );
}
