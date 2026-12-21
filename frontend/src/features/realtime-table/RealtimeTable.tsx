import type { ScreenSnapshot } from '../../types/domain.js';
import { VALUE_COLOR, signedV, valueLevel, STATUS_TEXT } from '../../core/format.js';

interface Props { snapshot: ScreenSnapshot | null }

export function RealtimeTable({ snapshot }: Props) {
  const rows = snapshot?.readings ?? [];
  const cfg = snapshot?.legend ?? { level1: 500, level2: 1000, level3: 1500 };
  return (
    <div className="panel tbl-panel">
      <div className="p-head"><span className="tri" /><h2>实时点位静电数据</h2><span className="en">数据实时刷新 · 每个点位显示最新一条</span></div>
      <div className="tbl-wrap">
        <table>
          <thead><tr><th>厂区</th><th>点位名称</th><th>静电电压(V)</th><th>状态</th><th>温湿度</th><th>时间</th></tr></thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={6} className="tbl-empty">暂无实时数据，等待第三方快照推送</td></tr>
            )}
            {rows.map(r => {
              const lv = r.level ?? valueLevel(r.valueV, cfg);
              return (
                <tr key={r.id}>
                  <td>{r.area}</td><td>{r.point}</td>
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
