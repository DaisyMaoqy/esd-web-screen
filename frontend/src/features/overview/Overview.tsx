import type { Overview } from '../../types/domain.js';
import { peakVText } from '../../core/format.js';
import { SHOW_HELP_TEXT } from '../../core/uiFlags.js';

interface Props { overview?: Overview }

const ICONS = {
  cloud: <svg viewBox="0 0 24 24"><path d="M7 18h10a4 4 0 0 0 .4-8A6 6 0 0 0 6 10a4 4 0 0 0 1 8z" /></svg>,
  plug: <svg viewBox="0 0 24 24"><path d="M9 3v6M15 3v6M6 9h12v4a6 6 0 0 1-12 0V9z" /><path d="M12 19v3" /></svg>,
  nodes: <svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14" /><circle cx="12" cy="12" r="9" /></svg>,
  rate: <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /><circle cx="12" cy="12" r="3.2" /></svg>,
  bell: <svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8" /><path d="M13.7 20a2 2 0 0 1-3.4 0" /></svg>,
  warn: <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 7v6" /><path d="M12 17h.01" /></svg>,
  danger: <svg viewBox="0 0 24 24"><path d="M12 4 2.8 20h18.4L12 4z" /><path d="M12 10v4" /><path d="M12 17h.01" /></svg>,
  peak: <svg viewBox="0 0 24 24"><path d="M12 3v18M5 8l7-5 7 5M5 16l7 5 7-5" /></svg>,
};

function Kpi({ tone, icon, value, label }: {
  tone: string; icon: keyof typeof ICONS; value: string | number; label: string;
}) {
  return (
    <div className={`kpi-card ${tone}`}>
      <div className="kpi-ico">{ICONS[icon]}</div>
      <div className="kpi-num">{value}</div>
      <div className="kpi-lbl">{label}</div>
    </div>
  );
}

/**
 * 左列：实时概况 + 静电报警统计，布局与口径对齐 esd-screen-monitor 的
 * col-left.html / kpi.js（在线传感器、离线、接入点位、在线率 + 两条细条；一/二/三级报警、峰值(V)）。
 */
export function OverviewPanel({ overview }: Props) {
  const o = overview;
  const total = o?.totalPoints ?? 0;
  const onlineRateText = o && total > 0 ? `${o.onlineRate.toFixed(2)}%` : '--';
  const normalRateText = o && o.onlinePoints > 0 ? `${o.normalRate.toFixed(2)}%` : '--';
  // 设备采集速度：后端按传感器报文节奏实测，上位机改「读取速度」后自动跟随。
  // 多采集程序时按「主值 + 台数 + 跨档区间」显示。
  const fast = o?.dataIntervalMs ?? null;
  const slow = o?.dataIntervalMaxMs ?? fast;
  const sources = o?.cadenceSources ?? 0;
  const hzText = (ms: number) => `${(1000 / ms).toFixed(1)} Hz`;
  let cadenceText = '--';
  if (fast && fast > 0) {
    const sameBand = !slow || Math.abs(slow - fast) / fast < 0.5; // 相差不到半档就按同速显示
    cadenceText = sameBand ? `${fast} ms · ${hzText(fast)}` : `${fast}–${slow} ms`;
    if (sources > 1) cadenceText += ` · ${sources} 台`;
  }
  return (
    <div className="side">
      <div className="panel side-panel">
        <div className="p-head"><span className="tri" /><h2>实时概况</h2><span className="en">OVERVIEW</span></div>
        <div className="p-body side-body">
          <div className="kpi-grid">
            <Kpi tone="c-blue" icon="cloud" value={o?.onlinePoints ?? '--'} label="在线传感器" />
            <Kpi tone="c-gray" icon="plug" value={o?.offlinePoints ?? '--'} label="离线" />
            <Kpi tone="c-green" icon="nodes" value={o?.totalPoints ?? '--'} label="接入点位" />
            <Kpi tone="c-blue" icon="rate" value={onlineRateText} label="在线率" />
          </div>
          <div className="gls-footer">
            <div className="gls-line"><span className="gls-lbl">在线率</span>
              <div className="gls-bar"><span style={{ width: `${o?.onlineRate ?? 0}%` }} /></div>
              <span className="gls-val">{onlineRateText}</span></div>
            <div className="gls-line"><span className="gls-lbl">在线点位正常率</span>
              <div className="gls-bar"><span style={{ width: `${o?.normalRate ?? 0}%` }} /></div>
              <span className="gls-val">{normalRateText}</span></div>
            <div className="gls-cadence"><span className="gls-lbl">设备采集速度</span>
              <span className="gls-val">{cadenceText}</span></div>
          </div>
        </div>
      </div>

      <div className="panel side-panel">
        <div className="p-head"><span className="tri" /><h2>静电报警统计</h2><span className="en">ALARM STAT</span></div>
        <div className="p-body side-body">
          <div className="kpi-grid">
            <Kpi tone="c-yellow" icon="bell" value={o?.level1 ?? '--'} label="一级报警" />
            <Kpi tone="c-orange" icon="warn" value={o?.level2 ?? '--'} label="二级报警" />
            <Kpi tone="c-red" icon="danger" value={o?.level3 ?? '--'} label="三级报警" />
            <Kpi tone="c-yellow" icon="peak" value={o && o.peakV > 0 ? peakVText(o.peakV) : '--'} label="峰值(V)" />
          </div>
          {SHOW_HELP_TEXT && <div className="side-foot">峰值 = 近 2 分钟全场最大 |静电压|<br />报警等级按 |V| 判定，正负号只表示极性</div>}
        </div>
      </div>
    </div>
  );
}
