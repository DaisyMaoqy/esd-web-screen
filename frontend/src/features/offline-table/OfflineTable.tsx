import type { ScreenSnapshot } from '../../types/domain.js';
import { useMarquee } from '../../core/useMarquee.js';

interface Props { snapshot: ScreenSnapshot | null }

export function OfflineTable({ snapshot }: Props) {
  const events = snapshot?.offlineEvents ?? [];
  const marquee = useMarquee();

  return (
    <div className="panel tbl-panel">
      <div className="p-head"><span className="tri" /><h2>实时点位离线消息</h2><span className="en">最近 12 条</span></div>
      <div className="tbl-wrap" ref={marquee.boxRef} onMouseEnter={marquee.onMouseEnter} onMouseLeave={marquee.onMouseLeave}>
        <table>
          <thead><tr><th>厂区</th><th>点位名称</th><th>状态</th><th>时间</th></tr></thead>
          <tbody ref={marquee.bodyRef}>
            {events.length === 0 && (
              <tr><td colSpan={4} className="tbl-empty">暂无离线消息，所有点位在线</td></tr>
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
