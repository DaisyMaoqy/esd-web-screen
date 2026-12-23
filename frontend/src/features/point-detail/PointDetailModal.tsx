import { useEffect, useRef, useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import type { PointDetail, PointHistory, ScreenSnapshot } from '../../types/domain.js';
import { Gauge } from './Gauge.js';
import { TrendChart, GAUGE_LEVEL_COLOR } from './TrendChart.js';
import { SHOW_HELP_TEXT } from '../../core/uiFlags.js';

interface Props {
  pointId: string | null;
  snapshot: ScreenSnapshot | null;
  onClose: () => void;
  onNotify: (msg: string | null) => void;
}

type Tab = 'realtime' | 'history';
const LVN = ['正常', '一级', '二级', '三级'];
/** 生效阈值来源说明（点位详情「报警阈值」行用） */
const LEVELS_SRC: Record<string, string> = { device: '上位机上报', channel: '链路独立阈值', global: '全局阈值' };
/** 风机阈值来源（analogIoBindingsRet.thresholdMode） */
const FAN_MODE: Record<string, string> = { manual: '手动阈值', 'follow-alarm-level3': '跟随三级报警' };
/** 设备统计数值：不带正号（正峰值/负峰值/平均值统一按原值显示，负值保留 '-'） */
const fmtV = (v: number | null): string => v == null ? '--' : `${Math.round(v).toLocaleString('en-US')} V`;
/** 温湿度保留一位小数（设备上报的是长浮点，如 24.43436050415） */
const fmtOne = (v: number | null | undefined): string => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(1) : '--');
const fmtClock = (t: string | null | undefined): string => {
  if (!t) return '--';
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? '--' : d.toLocaleTimeString('zh-CN', { hour12: false });
};
const localInput = (d: Date): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** 历史记录时间统一按本机时区显示（后端存的是 UTC ISO 串，直接截断会少 8 小时） */
const fmtDateTime = (t: string): string => {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return t.replace('T', ' ').slice(0, 19);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const isoOf = (s: string): string => {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
};

/** 点位详情弹窗：参照 esd-screen-monitor 的实时监测 / 历史回放双页签 */
export function PointDetailModal({ pointId, snapshot, onClose, onNotify }: Props) {
  const [tab, setTab] = useState<Tab>('realtime');
  const [detail, setDetail] = useState<PointDetail | null>(null);
  const [hist, setHist] = useState<PointHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [histError, setHistError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [from, setFrom] = useState(() => localInput(new Date(Date.now() - 3_600_000)));
  const [to, setTo] = useState(() => localInput(new Date()));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [playing, setPlaying] = useState(false);
  const [playIdx, setPlayIdx] = useState<number | null>(null);
  const playTimer = useRef<number | null>(null);
  const playCursor = useRef(-1);

  const refreshSeconds = snapshot?.overview.refreshSeconds ?? 6;
  const point = snapshot?.points.find(p => p.id === pointId) ?? detail?.point ?? null;
  const rows = hist?.rows ?? [];
  // pointId 是 `${machineId}:${设备编号}`；后端透传 machineId 时优先后端值，老接口按主键拆
  const idParts = (pointId ?? '').split(':');
  const machineId = point?.machineId ?? (idParts.length > 1 ? idParts[0] : '');
  const deviceNo = point?.code || (idParts.length > 1 ? idParts.slice(1).join(':') : (pointId ?? ''));
  // 链路（串口服务器 IP:端口）与厂区（lineId，如 L1）是两个概念：链路从实时拓扑里按点位反查
  const linkId = (() => {
    for (const l of snapshot?.topology?.links ?? []) {
      if (l.sensors.some(s => s.id === pointId)) return l.linkId;
    }
    return '';
  })();
  // 该点位在实时拓扑里的传感器 + 它绑定的继电器设备（DO 绑定 / 启停阈值 / 设备参数全部来自上位机上报）
  const live = (() => {
    for (const l of snapshot?.topology?.links ?? []) {
      const s = l.sensors.find(x => x.id === pointId);
      if (s) return s;
    }
    return null;
  })();
  const ioDev = live?.ioDevice
    ? (snapshot?.topology?.ioDevices ?? []).find(d => `${d.ip}:${d.port}` === live.ioDevice) ?? null
    : null;

  useEffect(() => {
    if (!pointId) return;
    setTab('realtime'); setDetail(null); setHist(null); setError(null); setHistError(null); setPage(1);
    setPlaying(false); setPlayIdx(null); playCursor.current = -1;
    let alive = true;
    const load = () => api.getPointDetail(pointId)
      .then(d => { if (alive) { setDetail(d); setError(null); } })
      .catch(e => { if (alive) setError(friendlyError(e)); });
    void load();
    const timer = window.setInterval(load, Math.max(3000, refreshSeconds * 1000));
    return () => { alive = false; window.clearInterval(timer); };
  }, [pointId, refreshSeconds]);

  useEffect(() => {
    if (!pointId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pointId, onClose]);

  // 历史回放自动播放：按采样节奏逐条推进，到末条自动暂停
  useEffect(() => {
    if (!playing) return;
    playTimer.current = window.setInterval(() => {
      playCursor.current += 1;
      if (playCursor.current >= rows.length) {
        setPlaying(false);
        setPlayIdx(rows.length ? rows.length - 1 : null);
        return;
      }
      setPlayIdx(playCursor.current);
    }, 800);
    return () => { if (playTimer.current) window.clearInterval(playTimer.current); };
  }, [playing, rows.length]);

  // 自动播放跟随翻页：把当前播放行所在页切出来
  useEffect(() => {
    if (playIdx == null) return;
    setPage(Math.floor(playIdx / pageSize) + 1);
  }, [playIdx, pageSize]);

  if (!pointId) return null;

  const queryHistory = async (f = from, t = to) => {
    const fi = isoOf(f), ti = isoOf(t);
    if (!fi || !ti || fi >= ti) { setHistError('请选择有效的开始与结束时间（开始须早于结束）'); return; }
    setLoading(true); setHistError(null); setPage(1);
    setPlaying(false); setPlayIdx(null); playCursor.current = -1;
    try {
      const h = await api.getPointHistory(pointId, fi, ti);
      setHist(h);
      if (!h.rows.length) setHistError('该时间范围内暂无历史采样数据（历史为服务端运行期缓冲，重启后从当前时刻起重新累积）');
      else if (h.truncated) onNotify('历史数据已达单次返回上限，请缩小时间范围分段查询');
    } catch (e) { setHistError(friendlyError(e)); setHist(null); }
    finally { setLoading(false); }
  };

  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const cur = Math.min(page, pages);
  const shown = rows.slice((cur - 1) * pageSize, cur * pageSize);
  const offline = !point?.online;
  const value = offline ? null : (point?.fieldV ?? detail?.point.fieldV ?? null);
  const level = point?.level ?? detail?.point.level ?? 0;
  const color = offline ? '#94a3b8' : GAUGE_LEVEL_COLOR[level];
  const stats = detail?.stats;

  const togglePlay = () => {
    if (playing) { setPlaying(false); return; }
    if (!rows.length) return;
    // 播完再次点击：从头开始
    if (playIdx == null || playIdx >= rows.length - 1) { playCursor.current = -1; setPlayIdx(null); }
    setPlaying(true);
  };

  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal detail-modal" role="dialog" aria-label="点位详情">
        <div className="modal-head">
          <div>
            <div className="modal-title">点位详情 · {point?.name || point?.code || pointId}</div>
            {/* 副标题按字段拆开：机器 / 设备编号 / 厂区 / 链路，各出现一次，不再打印复合主键导致编号重复 */}
            <div className="modal-sub">
              {machineId ? `机器 ${machineId} · ` : ''}设备 {deviceNo || '--'} · 厂区 {point?.area ?? '--'}
              {linkId ? ` · 链路 ${linkId}` : ''}
              {point?.simulated ? ' · 模拟演示值' : ''}
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="detail-tabs">
          <button className={`detail-tab ${tab === 'realtime' ? 'on' : ''}`} onClick={() => setTab('realtime')}>⚡ 实时监测</button>
          <button className={`detail-tab ${tab === 'history' ? 'on' : ''}`} onClick={() => setTab('history')}>📜 历史回放</button>
          {SHOW_HELP_TEXT && <span className="detail-src">实时数据来源：第三方快照接口 · 历史数据来源：第三方历史接口</span>}
        </div>
        <div className="modal-body detail-body">
          {error && <div className="detail-error">{error}</div>}
          {tab === 'realtime' ? <>
            <div className="gauge-panel">
              <div className="gauge-wrap"><Gauge value={value} level={level} /></div>
              <div className="gauge-reading">
                <div className="gauge-num"><b style={{ color }}>{value == null ? '--' : `${value > 0 ? '+' : ''}${value.toFixed(1)}`}</b><span>V</span></div>
                <div className="gauge-level" style={{ color }}>{offline ? '离线' : LVN[level] + (level ? '报警' : '')}</div>
              </div>
              <div className="gauge-minis">
                <div className="mini-row">
                  <div className="mini-stat"><b>{fmtOne(point?.temperature ?? detail?.point.temperature)}</b><span>温度 ℃</span></div>
                  <div className="mini-stat"><b>{fmtOne(point?.humidity ?? detail?.point.humidity)}</b><span>湿度 %</span></div>
                </div>
                <div className="mini-row">
                  <div className="mini-stat"><b>{fmtClock(point?.updatedAt ?? detail?.point.updatedAt)}</b><span>最后更新</span></div>
                  <div className="mini-stat"><b style={{ color: point?.fanStatus === 'fault' ? '#94a3b8' : undefined }}>{point?.fanLabel ?? '--'}</b><span>风机状态</span></div>
                </div>
              </div>
              <div className="storage-info">
                <h4>设备统计（近 {stats?.windowHours ?? 24} 小时）</h4>
                <table><tbody>
                  <tr><td>采样总数</td><td>{stats?.count ?? '--'}</td></tr>
                  <tr><td>正峰值</td><td>{fmtV(stats?.max ?? null)}</td></tr>
                  <tr><td>负峰值</td><td>{fmtV(stats?.min ?? null)}</td></tr>
                  <tr><td>平均值</td><td>{fmtV(stats?.avg ?? null)}</td></tr>
                  <tr><td>最高等级</td><td>{stats ? LVN[stats.maxLevel] : '--'}</td></tr>
                  <tr title={detail?.levelsSource ? `阈值来源：${LEVELS_SRC[detail.levelsSource] ?? detail.levelsSource}` : undefined}>
                    <td>报警阈值</td>
                    <td>{detail?.levels
                      ? `${detail.levels.level1} / ${detail.levels.level2} / ${detail.levels.level3} V`
                      : '--'}
                      <span className="lv-src">（{LEVELS_SRC[detail?.levelsSource ?? 'global'] ?? '全局阈值'}）</span>
                    </td>
                  </tr>
                  {/* 以下三行全部来自上位机实时上报（analogIoBindingsRet / AnalogIoState），未上报就写「未上报」，不填默认值 */}
                  <tr title="上位机 analogIoBindingsRet 上报的 DO 绑定：哪个 DO 通道、挂在哪台继电器串口服务器上">
                    <td>DO 绑定</td>
                    <td>{live
                      ? (live.doChannel ? `DO${live.doChannel} · ${live.ioDevice ?? '—'}` : '未绑定')
                      : '--'}</td>
                  </tr>
                  <tr title="设备侧维护的风机启停阈值：analogIoBindingsRet.threshold（启动/动作）/ stopThreshold（停止/释放）">
                    <td>风机阈值</td>
                    <td>{live && (live.fanStartV != null || live.fanStopV != null)
                      ? `${live.fanStartV ?? '—'} / ${live.fanStopV ?? '—'} V${live.fanThresholdMode ? `（${FAN_MODE[live.fanThresholdMode] ?? live.fanThresholdMode}）` : ''}`
                      : '未上报'}</td>
                  </tr>
                  <tr title="AnalogIoState 上报的继电器实时状态；设备参数（启用、从站、DO 路、常闭反转、超时、重连）由桌面端决定，上报了才显示">
                    <td>继电器</td>
                    <td>{ioDev
                      ? [
                          `${ioDev.ip}:${ioDev.port}`,
                          ioDev.connected ? '已连接' : '未连接',
                          ioDev.slaveId != null ? `从站 ${ioDev.slaveId}` : null,
                          ioDev.channel != null ? `DO 路 ${ioDev.channel}` : null,
                          ioDev.invertLogic != null || ioDev.reverseDirection != null
                            ? (ioDev.invertLogic ?? ioDev.reverseDirection) ? '常闭' : '常开'
                            : null,
                          ioDev.connectTimeoutMs != null ? `超时 ${ioDev.connectTimeoutMs}ms` : null,
                          ioDev.reconnectMs != null ? `重连 ${ioDev.reconnectMs}ms` : null,
                        ].filter(Boolean).join(' · ')
                      : (live?.ioDevice ? `${live.ioDevice} · 未上报状态` : '--')}</td>
                  </tr>
                </tbody></table>
                {SHOW_HELP_TEXT && <small>服务运行期内存统计，重启后重新累计</small>}
              </div>
            </div>
            <div className="chart-panel">
              <div className="chart-title">
                <span>实时静电趋势</span>
                <span>最近 {detail?.trendSeconds ?? 120} 秒</span>
              </div>
              <TrendChart points={detail?.trend ?? []} levels={detail?.levels ?? null} />
            </div>
          </> : <>
            <div className="history-controls">
              <label>开始时间</label><input type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} />
              <label>结束时间</label><input type="datetime-local" value={to} onChange={e => setTo(e.target.value)} />
              <button className="btn primary" disabled={loading} onClick={() => void queryHistory()}>{loading ? '查询中…' : '🔍 查询'}</button>
              <button className="btn" onClick={() => {
                const t = localInput(new Date()), f = localInput(new Date(Date.now() - 3_600_000));
                setFrom(f); setTo(t); void queryHistory(f, t);
              }}>最近 1 小时</button>
              <button className="btn" disabled={!rows.length} onClick={togglePlay}>
                {playing ? '⏸ 暂停' : '▶ 自动播放'}
              </button>
            </div>
            {SHOW_HELP_TEXT && <div className="history-range-info">支持查询近三年数据；单次最多返回 5000 条，超出时仅显示最新部分，请缩小时间范围分段查询{hist?.source === 'mock' ? ' · 当前为模拟数据源' : ''}</div>}
            {histError && <div className="detail-error">{histError}</div>}
            <div className="chart-panel hist-chart">
              <div className="chart-title"><span>历史静电趋势</span><span>{hist ? `共 ${hist.total} 条` : '选择时间后加载'}</span></div>
              <TrendChart points={rows} levels={detail?.levels ?? null} cursor={playIdx} />
            </div>
            <div className="hist-col">
              <div className="table-scroll">
                <table className="history-table">
                  <thead><tr><th>序号</th><th>时间</th><th>静电值(V)</th><th>等级</th><th>温度</th><th>湿度</th></tr></thead>
                  <tbody>
                    {shown.map((r, i) => {
                      const gi = (cur - 1) * pageSize + i;
                      const active = playIdx === gi;
                      return (
                        <tr key={`${r.t}-${i}`} className={active ? 'row-active' : ''}
                          ref={active ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}>
                          <td>{gi + 1}</td>
                          <td>{fmtDateTime(r.t)}</td>
                          <td style={{ color: GAUGE_LEVEL_COLOR[r.level] }}>{r.v > 0 ? '+' : ''}{r.v.toFixed(1)}</td>
                          <td>{LVN[r.level]}</td>
                          <td>{r.temperature == null ? '--' : `${r.temperature.toFixed(1)}℃`}</td>
                          <td>{r.humidity == null ? '--' : `${r.humidity.toFixed(1)}%`}</td>
                        </tr>
                      );
                    })}
                    {!shown.length && <tr><td colSpan={6} className="hist-empty">暂无历史采样数据</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="history-pager">
                <button className="pager-btn" disabled={cur <= 1} onClick={() => setPage(cur - 1)}>上一页</button>
                <span className="pager-info">共 {rows.length} 条 · 第 {cur}/{pages} 页</span>
                <button className="pager-btn" disabled={cur >= pages} onClick={() => setPage(cur + 1)}>下一页</button>
                <select className="pager-size" value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}>
                  <option value={20}>20条/页</option><option value={50}>50条/页</option><option value={100}>100条/页</option>
                </select>
              </div>
            </div>
          </>}
        </div>
      </div>
    </div>
  );
}
