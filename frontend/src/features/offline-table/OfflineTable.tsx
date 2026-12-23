import type { ScreenSnapshot } from '../../types/domain.js';
import { LOCKED_TEXT } from '../../core/uiFlags.js';
import { useMarquee } from '../../core/useMarquee.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  /** 未登录：不展示任何离线记录，只给「系统未启用」占位 */
  locked?: boolean;
}

export function OfflineTable({ snapshot, locked = false }: Props) {
  const events = locked ? [] : snapshot?.offlineEvents ?? [];
  const marquee = useMarquee();

  return (
    <div className="panel tbl-panel">
      <div className="p-head"><span className="tri" /><h2>点位离线消息</h2><span className="en">最近 12 条</span></div>
      <div className="tbl-wrap" ref={marquee.boxRef} onMouseEnter={marquee.onMouseEnter} onMouseLeave={marquee.onMouseLeave}>
        <table>
          <colgroup>
            <col style={{ width: '22%' }} /><col style={{ width: '34%' }} /><col style={{ width: '18%' }} /><col style={{ width: '26%' }} />
          </colgroup>
          <thead><tr><th>厂区</th><th>点位名称</th><th>状态</th><th>时间</th></tr></thead>
          <tbody ref={marquee.bodyRef}>
            {events.length === 0 && (
              <tr><td colSpan={4} className="tbl-empty">{locked ? LOCKED_TEXT : '暂无离线消息，所有点位在线'}</td></tr>
            )}
            {events.map(e => (
              <tr key={e.id}><td>{e.area}</td><td>{e.point}</td><td className="st-off">{e.status}</td><td>{e.time}</td></tr>
            ))}
          </tbody>
          {marquee.loop && (
            <tbody className="grid-clone" aria-hidden="true">
              {events.map(e => (
                <tr key={`c-${e.id}`}><td>{e.area}</td><td>{e.point}</td><td className="st-off">{e.status}</td><td>{e.time}</td></tr>
              ))}
            </tbody>
          )}
        </table>
      </div>
    </div>
  );
}
