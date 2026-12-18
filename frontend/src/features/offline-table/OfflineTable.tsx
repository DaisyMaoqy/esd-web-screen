import type { ScreenSnapshot } from '../../types/domain.js';

interface Props { snapshot: ScreenSnapshot | null }

export function OfflineTable({ snapshot }: Props) {
  return (
    <div className="panel tbl-panel">
      <div className="p-head"><span className="tri" /><h2>实时点位离线消息</h2><span className="en">数据实时刷新 · 保留最近 12 条</span></div>
      <div className="tbl-wrap">
        <table>
          <thead><tr><th>厂区</th><th>点位名称</th><th>状态</th><th>时间</th></tr></thead>
          <tbody>
            {(snapshot?.offlineEvents ?? []).length === 0 && (
              <tr><td colSpan={4} className="tbl-empty">暂无离线消息，所有点位在线</td></tr>
            )}
            {(snapshot?.offlineEvents ?? []).map(e => (
              <tr key={e.id}><td>{e.area}</td><td>{e.point}</td><td className="st-off">{e.status}</td><td>{e.time}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
