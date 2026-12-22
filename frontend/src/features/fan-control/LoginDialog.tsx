import { useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import type { UserRole } from '../../types/domain.js';
import { SHOW_HELP_TEXT } from '../../core/uiFlags.js';

interface Props { open: boolean; onClose: () => void; onSuccess: (name: string, role: UserRole) => void }

export function LoginDialog({ open, onClose, onSuccess }: Props) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open) return null;

  const submit = async () => {
    setBusy(true); setError(null);
    try { const d = await api.login(username, password); onSuccess(d.username, d.role); onClose(); setPassword(''); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal login-modal">
        <div className="modal-head">
          <div><div className="modal-title">🔑 操作员登录</div>{SHOW_HELP_TEXT && <div className="modal-sub">大屏只读展示无需登录；管理员可编辑配置与控制风机，普通用户仅可查看</div>}</div>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body form-grid">
          <label>用户名<input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" /></label>
          <label>密码<input type="password" value={password} onChange={e => setPassword(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void submit(); }} autoComplete="current-password" /></label>
          {error && <div className="form-error">{error}</div>}
          <div className="modal-actions"><button className="btn" onClick={onClose}>取消</button><button className="btn primary" disabled={busy} onClick={submit}>{busy ? '登录中…' : '登录'}</button></div>
        </div>
      </div>
    </div>
  );
}
