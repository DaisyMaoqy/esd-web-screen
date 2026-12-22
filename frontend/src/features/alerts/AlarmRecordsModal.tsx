import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import type { AlarmEvent, AlarmLevel, ScreenSnapshot } from '../../types/domain.js';

interface Props {
  open: boolean;
  onClose: () => void;
  /** 实时快照：用于点位名称显示与厂区下拉（只读，不参与查询条件） */
  snapshot: ScreenSnapshot | null;
}

const LV_LABEL: Record<number, string> = { 0: '正常', 1: '一级', 2: '二级', 3: '三级' };
const LV_CLASS: Record<number, string> = { 0: 'lv-none', 1: 'lv-1', 2: 'lv-2', 3: 'lv-3' };
/** 时间窗档位，与桌面工具「报警记录」一致 */
const HOURS = [{ v: 1, label: '近 1 小时' }, { v: 24, label: '近 24 小时' }, { v: 168, label: '近 7 天' }];
const PAGE_SIZES = [10, 20, 50, 100];
const LV_OPTIONS = [1, 2, 3] as const;

const p2 = (n: number): string => String(n).padStart(2, '0');
const hms = (ms: number): string => {
  const d = new Date(ms);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};
/** 窗口跨天时带月-日，否则只显示时分秒（同桌面工具 timeText） */
const whenText = (iso: string | null, spanMs: number): string => {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  const d = new Date(ms);
  return spanMs > 86_400_000 ? `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${hms(ms)}` : hms(ms);
};
const alarmDurationText = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${p2(s % 60)} 秒`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
};
const fmtV = (v: number): string => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;

/**
 * 告警记录弹窗：查询与分页对齐桌面工具「报警记录」——
 * 厂区 / 等级多选（带条数）/ 状态 / 时间窗；时间窗右端在打开或改筛选时定格，
 * 翻页过程中不再滑动，避免「共 N 条」「总页数」每翻一页都在变。
 */
export function AlarmRecordsModal({ open, onClose, snapshot }: Props) {
  const [rows, setRows] = useState<AlarmEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<{ 1: number; 2: number; 3: number }>({ 1: 0, 2: 0, 3: 0 });
  const [area, setArea] = useState('');
  const [levels, setLevels] = useState<AlarmLevel[]>([]);
  const [status, setStatus] = useState<'' | 'active' | 'closed'>('');
  const [hours, setHours] = useState(1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  /** 时间窗右端（打开弹窗 / 改筛选时定格） */
  const [endTs, setEndTs] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** 打开或改筛选：重新定格时间窗并回到第 1 页 */
  const resetWindow = useCallback(() => { setEndTs(Date.now()); setPage(1); }, []);

  useEffect(() => { if (open) resetWindow(); }, [open, resetWindow]);

  const spanMs = hours * 3_600_000;

  const load = useCallback(async () => {
    if (!open || !endTs) return;
    setLoading(true); setError(null);
    try {
      const res = await api.getAlarmEvents({
        area: area || undefined,
        levels: levels.length ? levels : undefined,
        status: status || undefined,
        from: new Date(endTs - spanMs).toISOString(),
        to: new Date(endTs).toISOString(),
        page, pageSize,
      });
      setRows(res.rows);
      setTotal(res.total);
      setFacets(res.facets ?? { 1: 0, 2: 0, 3: 0 });
      // 数据变少导致当前页越界：退到最后一页再取一次（只回退一次，effect 会重新拉）
      const pages = Math.max(1, Math.ceil(res.total / pageSize));
      if (page > pages) setPage(pages);
    } catch (e) { setError(friendlyError(e)); setRows([]); setTotal(0); }
    finally { setLoading(false); }
  }, [open, endTs, spanMs, area, levels, status, page, pageSize]);

  useEffect(() => { void load(); }, [load]);

  /** 点位主键 → 显示名（来自实时快照，未命中就回退主键） */
  const nameOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of snapshot?.points ?? []) m.set(p.id, p.name);
    return m;
  }, [snapshot]);

  /** 厂区下拉：实时快照里出现过的厂区 + 「其他」 */
  const areaOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of snapshot?.points ?? []) if (p.area) set.add(p.area);
    return [...set].sort();
  }, [snapshot]);

  if (!open) return null;

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const cur = Math.min(page, pages);
  const hoursLabel = HOURS.find(h => h.v === hours)?.label ?? `近 ${hours} 小时`;

  const toggleLevel = (lv: AlarmLevel) => {
    setLevels(prev => prev.includes(lv) ? prev.filter(x => x !== lv) : [...prev, lv]);
    resetWindow();
  };

  /** 页码：首页 / 当前页附近 / 末页，中间用 … 省略（同桌面工具） */
  const pageList = (): Array<number | 'gap'> => {
    const keep = new Set([1, pages, cur - 1, cur, cur + 1].filter(p => p >= 1 && p <= pages));
    const list = [...keep].sort((a, b) => a - b);
    const out: Array<number | 'gap'> = [];
    list.forEach((p, i) => {
      if (i > 0 && p - list[i - 1] > 1) out.push('gap');
      out.push(p);
    });
    return out;
  };

  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal users-modal alarm-modal" role="dialog" aria-label="告警记录">
        <div className="modal-head">
          <div>
            <div className="modal-title">📋 告警记录</div>
            <div className="modal-sub">共 {total} 条 · 按时间倒序 · {hoursLabel}（截至 {endTs ? hms(endTs) : '—'}）</div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="modal-body">
          <div className="alarm-filters">
            <label>厂区
              <select value={area} onChange={e => { setArea(e.target.value); resetWindow(); }}>
                <option value="">全部厂区</option>
                {areaOptions.map(a => <option key={a} value={a}>{a}</option>)}
                <option value="其他">其他</option>
              </select>
            </label>
            <label>等级
              <span className="al-chips">
                <button type="button" className={`al-chip ${levels.length ? '' : 'on'}`}
                  onClick={() => { setLevels([]); resetWindow(); }}>全部</button>
                {LV_OPTIONS.map(lv => (
                  <button type="button" key={lv} className={`al-chip lv-${lv} ${levels.includes(lv) ? 'on' : ''}`}
                    onClick={() => toggleLevel(lv)}>
                    {LV_LABEL[lv]}<i>{facets[lv] ?? 0}</i>
                  </button>
                ))}
              </span>
            </label>
            <label>状态
              <select value={status} onChange={e => { setStatus(e.target.value as typeof status); resetWindow(); }}>
                <option value="">全部</option>
                <option value="active">未恢复</option>
                <option value="closed">已恢复</option>
              </select>
            </label>
            <label>时间
              <select value={hours} onChange={e => { setHours(Number(e.target.value)); resetWindow(); }}>
                {HOURS.map(h => <option key={h.v} value={h.v}>{h.label}</option>)}
              </select>
            </label>
            <button className="btn" disabled={loading} onClick={() => void load()}>🔄 刷新</button>
            {error && <span className="form-error">{error}</span>}
          </div>

          <div className="alarm-table-wrap">
            <table className="us-table alarm-table">
              <thead><tr>
                <th>开始时间</th><th>厂区</th><th>点位</th><th>通道</th><th>等级</th>
                <th>触发峰值</th><th>持续</th><th>状态</th><th>恢复时间</th>
              </tr></thead>
              <tbody>
                {rows.map((r, i) => {
                  const start = Date.parse(r.startTime);
                  const end = r.endTime ? Date.parse(r.endTime) : null;
                  const dur = Number.isNaN(start) ? 0 : Math.max(0, (end ?? Date.now()) - start);
                  return (
                    <tr key={r.id || `${r.pointId}-${r.startTime}-${i}`}>
                      <td>{whenText(r.startTime, spanMs)}</td>
                      <td>{r.area || '其他'}</td>
                      <td>{nameOf.get(r.pointId) ?? '—'}</td>
                      <td className="al-mono">{r.pointId}</td>
                      <td><span className={`bar-value ${LV_CLASS[r.level]}`}>{LV_LABEL[r.level] ?? '—'}</span></td>
                      <td className="num">{fmtV(r.peakV)}</td>
                      <td>{alarmDurationText(dur)}</td>
                      <td><span className={r.status === 'active' ? 'al-state on' : 'al-state'}>{r.status === 'active' ? '未恢复' : '已恢复'}</span></td>
                      <td>{whenText(r.endTime, spanMs)}</td>
                    </tr>
                  );
                })}
                {!rows.length && !loading && <tr><td colSpan={9} className="alarm-empty">当前筛选条件下没有告警记录</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="history-pager alarm-pager">
            <button className="pager-btn" disabled={cur <= 1} onClick={() => setPage(cur - 1)} aria-label="上一页">‹</button>
            {pageList().map((p, i) => p === 'gap'
              ? <span key={`gap-${i}`} className="pager-gap">…</span>
              : <button key={p} className={`pager-btn ${p === cur ? 'on' : ''}`} disabled={p === cur}
                onClick={() => setPage(p)}>{p}</button>)}
            <button className="pager-btn" disabled={cur >= pages} onClick={() => setPage(cur + 1)} aria-label="下一页">›</button>
            <span className="pager-info">共 {total} 条 · 第 {cur}/{pages} 页</span>
            <select className="pager-size" value={pageSize}
              onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}>
              {PAGE_SIZES.map(n => <option key={n} value={n}>{`每页 ${n} 条`}</option>)}
            </select>
          </div>
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
