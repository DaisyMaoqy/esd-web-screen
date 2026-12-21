import { useCallback, useEffect, useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import type { AlarmEvent, AlarmLevel } from '../../types/domain.js';

interface Props {
  open: boolean;
  onClose: () => void;
}

const LV_LABEL: Record<AlarmLevel, string> = { 0: '正常', 1: '一级', 2: '二级', 3: '三级' };
const LV_CLASS: Record<AlarmLevel, string> = { 0: 'lv-none', 1: 'lv-1', 2: 'lv-2', 3: 'lv-3' };
const fmtTime = (t: string | null | undefined): string => {
  if (!t) return '—';
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false });
};
const fmtV = (v: number): string => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;

/** 告警记录弹窗：展示 0→≥1 开事件、回 0 关事件，按开始时间倒序 */
export function AlarmRecordsModal({ open, onClose }: Props) {
  const [rows, setRows] = useState<AlarmEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<'' | 'active' | 'closed'>('');
  const [level, setLevel] = useState<'' | number>('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await api.getAlarmEvents({
        status: status || undefined,
        level: level === '' ? undefined : Number(level),
        limit: 100,
      });
      setRows(res.rows); setTotal(res.total);
    } catch (e) { setError(friendlyError(e)); setRows([]); setTotal(0); }
    finally { setLoading(false); }
  }, [status, level]);

  useEffect(() => { if (open) void load(); }, [open, load]);

  if (!open) return null;

  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal users-modal">
        <div className="modal-head">
          <div>
            <div className="modal-title">📋 告警记录</div>
            <div className="modal-sub">告警触发与恢复记录 · 按开始时间倒序 · 共 {total} 条</div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="modal-body">
          <div className="alarm-filters">
            <label>状态
              <select value={status} onChange={e => setStatus(e.target.value as typeof status)}>
                <option value="">全部</option>
                <option value="active">未恢复</option>
                <option value="closed">已恢复</option>
              </select>
            </label>
            <label>等级
              <select value={level} onChange={e => setLevel(e.target.value === '' ? '' : Number(e.target.value))}>
                <option value="">全部</option>
                <option value={1}>一级</option>
                <option value={2}>二级</option>
                <option value={3}>三级</option>
              </select>
            </label>
            <button className="btn" disabled={loading} onClick={() => void load()}>🔄 刷新</button>
            {error && <span className="form-error">{error}</span>}
          </div>

          <table className="us-table alarm-table">
            <thead><tr>
              <th>开始时间</th><th>厂区</th><th>点位</th><th>等级</th><th>峰值电压</th><th>状态</th><th>恢复时间</th>
            </tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <td>{fmtTime(r.startTime)}</td>
                  <td>{r.area}</td>
                  <td>{r.pointId}</td>
                  <td><span className={`bar-value ${LV_CLASS[r.level]}`}>{LV_LABEL[r.level]}</span></td>
                  <td className="num">{fmtV(r.peakV)}</td>
                  <td>
                    <span className={`us-chip ${r.status === 'active' ? 'alarm' : 'on'}`}>
                      {r.status === 'active' ? '未恢复' : '已恢复'}
                    </span>
                  </td>
                  <td>{fmtTime(r.endTime)}</td>
                </tr>
              ))}
              {!rows.length && !loading && <tr><td colSpan={7} className="alarm-empty">暂无告警记录</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
