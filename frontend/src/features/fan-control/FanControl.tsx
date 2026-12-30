import { useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import type { PointSnapshot } from '../../types/domain.js';

interface Props {
  point: PointSnapshot;
  authed: boolean;
  onNeedLogin: (hint?: string) => void;
  onNotify: (msg: string | null) => void;
}

/** 每个点位风机独立控制：二次确认 + 加载态 + 错误映射，命令结果由 SSE 广播回大屏 */
export function FanControl({ point, authed, onNeedLogin, onNotify }: Props) {
  const [pending, setPending] = useState<'run' | 'stop' | null>(null);
  const [busy, setBusy] = useState(false);

  const ask = (cmd: 'run' | 'stop') => {
    if (!authed) { onNeedLogin('控制风机需要管理员登录后再操作'); return; }
    setPending(cmd);
  };
  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const r = await api.commandFan(point.id, pending);
      onNotify(`${point.area} · ${point.name} 风机已${pending === 'run' ? '启动' : '切待机'}：${r.message}`);
    } catch (e) {
      onNotify(friendlyError(e));
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  return (
    <div className="fan-ctrl" onClick={e => e.stopPropagation()}>
      <span className="fc-label">风机控制</span>
      {!authed
        ? <span className="fc-readonly">只读 · 管理员可控制</span>
        : <>
          <button className={`fc-btn ${point.fanStatus === 'run' ? 'active' : ''}`}
            disabled={busy || point.fanStatus === 'fault' || point.fanStatus === 'unconfigured'} onClick={() => ask('run')}>▶ 运行</button>
          <button className={`fc-btn ${point.fanStatus === 'stop' ? 'active' : ''}`}
            disabled={busy || point.fanStatus === 'fault' || point.fanStatus === 'unconfigured'} onClick={() => ask('stop')}>■ 待机</button>
        </>}
      {pending && (
        <div className="fc-confirm">
          <span>确认{pending === 'run' ? '启动' : '停止'}该点位风机？</span>
          <button disabled={busy} onClick={confirm}>{busy ? '下发中…' : '确认'}</button>
          <button disabled={busy} onClick={() => setPending(null)}>取消</button>
        </div>
      )}
    </div>
  );
}
