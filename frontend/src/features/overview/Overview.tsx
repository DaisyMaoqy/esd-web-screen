import type { Overview } from '../../types/domain.js';

interface Props { overview?: Overview; refreshSeconds?: number }

export function OverviewPanel({ overview, refreshSeconds = 6 }: Props) {
  return (
    <div className="side">
      <div className="panel">
        <div className="p-head"><span className="tri" /><h2>实况概况</h2><span className="en">OVERVIEW</span></div>
        <div className="p-body">
          <div className="side-metrics">
            <div className="metric">
              <div className="m-ico">
                <svg viewBox="0 0 24 24"><path d="M4 16a4 4 0 0 1 1-7.9A6 6 0 0 1 16.5 7 4.5 4.5 0 0 1 20 16" /><path d="M9 19h6M12 16v3" /></svg>
              </div>
              <div className="m-num">{overview?.onlinePoints ?? '--'}</div>
              <div className="m-lab">在线点位</div>
            </div>
            <div className="m-div" />
            <div className="metric">
              <div className="m-ico">
                <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /><path d="M12 4v3M12 17v3M4 12h3M17 12h3" /><circle cx="12" cy="12" r="2.5" /></svg>
              </div>
              <div className="m-num">{overview?.totalPoints ?? '--'}</div>
              <div className="m-lab">点位总数</div>
            </div>
            <div className="m-div" />
            <div className="side-foot">数据实时刷新 · <b>{refreshSeconds} s</b><br />{overview?.networkStatus ?? '等待数据源接入'}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
