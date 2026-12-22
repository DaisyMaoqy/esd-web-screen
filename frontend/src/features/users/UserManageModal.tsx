import { useEffect, useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import type { ParamState, PublicUser, UserRole } from '../../types/domain.js';
import { SHOW_HELP_TEXT } from '../../core/uiFlags.js';

interface Props {
  open: boolean;
  onClose: () => void;
  onNotify: (msg: string | null) => void;
}

/** 用户权限管理：仅管理员可见。viewer 只读展示界面，admin 可编辑配置与控制风机 */
export function UserManageModal({ open, onClose, onNotify }: Props) {
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [state, setState] = useState<ParamState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ username: '', password: '', role: 'viewer' as UserRole });
  const [pwTarget, setPwTarget] = useState<string | null>(null);
  const [pwValue, setPwValue] = useState('');
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);

  const load = async () => {
    try {
      const [list, s] = await Promise.all([api.getUsers(), api.getParamState()]);
      setUsers(list); setState(s); setError(null);
    } catch (e) { setError(friendlyError(e)); }
  };

  useEffect(() => { if (open) { void load(); setPwTarget(null); setRemoveTarget(null); } }, [open]);
  if (!open) return null;

  const run = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(true); setError(null);
    try { await fn(); await load(); onNotify(okMsg); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  };

  const create = () => {
    if (!draft.username.trim() || draft.password.length < 8) { setError('请填写用户名与至少 8 位密码'); return; }
    void run(() => api.createUser(draft), `已创建用户 ${draft.username}`);
    setDraft({ username: '', password: '', role: 'viewer' });
  };

  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal users-modal">
        <div className="modal-head">
          <div>
            <div className="modal-title">👥 用户权限管理</div>
            {SHOW_HELP_TEXT && <div className="modal-sub">普通用户（viewer）只能看展示界面；管理员（admin）可编辑配置、控制风机</div>}
          </div>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">
          {SHOW_HELP_TEXT && state && (
            <div className="us-hint">
              工艺参数来源：第三方接口（{state.upstreamName}）· v{state.version}
              {state.stale ? ' · 接口异常，正用缓存值' : ''}
              {' · '}{state.writable ? '可写回第三方' : '第三方只读，编辑已禁用'}
            </div>
          )}

          <table className="us-table">
            <thead><tr><th>用户名</th><th>角色</th><th>状态</th><th>最后登录</th><th>操作</th></tr></thead>
            <tbody>
              {users.map(u => (
                <tr key={u.id} className={u.enabled ? '' : 'us-disabled'}>
                  <td>{u.username}</td>
                  <td>
                    <select value={u.role} disabled={busy}
                      onChange={e => void run(() => api.updateUser(u.id, { role: e.target.value as UserRole }), `${u.username} 角色已更新`)}>
                      <option value="viewer">普通用户（只读）</option>
                      <option value="admin">管理员</option>
                    </select>
                  </td>
                  <td><span className={`us-chip ${u.enabled ? 'on' : 'off'}`}>{u.enabled ? '启用' : '停用'}</span></td>
                  <td>{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('zh-CN', { hour12: false }) : '—'}</td>
                  <td className="us-row-actions">
                    <button className="btn" disabled={busy}
                      onClick={() => void run(() => api.updateUser(u.id, { enabled: !u.enabled }), `${u.username} 状态已更新`)}>
                      {u.enabled ? '停用' : '启用'}
                    </button>
                    <button className="btn" disabled={busy}
                      onClick={() => { setPwTarget(pwTarget === u.id ? null : u.id); setPwValue(''); }}>重置密码</button>
                    <button className="btn danger" disabled={busy} onClick={() => setRemoveTarget(u.id)}>删除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {pwTarget && (
            <div className="us-inline">
              <span>为用户「{users.find(u => u.id === pwTarget)?.username}」设置新密码（至少 8 位，旧令牌立即失效）</span>
              <input type="password" value={pwValue} onChange={e => setPwValue(e.target.value)} placeholder="新密码" />
              <button className="btn primary" disabled={busy} onClick={() => void run(
                () => api.resetUserPassword(pwTarget, pwValue), '密码已重置，该用户需重新登录')}>确认</button>
              <button className="btn" onClick={() => setPwTarget(null)}>取消</button>
            </div>
          )}
          {removeTarget && (
            <div className="us-inline warn">
              <span>确认删除用户「{users.find(u => u.id === removeTarget)?.username}」？此操作不可恢复。</span>
              <button className="btn danger" disabled={busy}
                onClick={() => void run(() => api.deleteUser(removeTarget), '用户已删除').then(() => setRemoveTarget(null))}>确认删除</button>
              <button className="btn" onClick={() => setRemoveTarget(null)}>取消</button>
            </div>
          )}

          <div className="us-add">
            <div className="cfg-group-title">新增用户</div>
            <div className="us-add-row">
              <input value={draft.username} maxLength={32} placeholder="用户名（字母/数字/_-.）" onChange={e => setDraft({ ...draft, username: e.target.value })} />
              <input type="password" value={draft.password} placeholder="初始密码（≥8 位）" onChange={e => setDraft({ ...draft, password: e.target.value })} />
              <select value={draft.role} onChange={e => setDraft({ ...draft, role: e.target.value as UserRole })}>
                <option value="viewer">普通用户（只读）</option>
                <option value="admin">管理员</option>
              </select>
              <button className="btn primary" disabled={busy} onClick={create}>＋ 添加用户</button>
            </div>
          </div>

          <div className="modal-actions">
            <span className="form-error">{error}</span>
            <button className="btn" onClick={onClose}>关闭</button>
          </div>
        </div>
      </div>
    </div>
  );
}
