import { useEffect, useRef, useState } from 'react';
import { ApiClientError, api } from '../../api/client.js';
import type { UserRole } from '../../types/domain.js';
import { SHOW_HELP_TEXT } from '../../core/uiFlags.js';

interface Props {
  open: boolean;
  /** 从受限操作（编辑配置 / 控制风机等）跳转登录时的场景说明，例如「编辑配置需要管理员登录」 */
  hint?: string | null;
  onClose: () => void;
  onSuccess: (name: string, role: UserRole) => void;
}

/** 登录失败 → 分场景给出明确提示（登录场景下不再复用 API 的通用 UNAUTHORIZED/OFFLINE 文案） */
function loginErrorText(e: unknown): string {
  if (e instanceof ApiClientError) {
    if (e.offline) return '无法连接服务器，请检查网络后重试';
    if (e.status === 401) return '用户名或密码错误，请重新输入';
    if (e.status === 429) return '登录尝试过于频繁，请稍后再试';
    if (e.status === 400) {
      return e.message && e.message !== '请求参数不合法' ? e.message : '请输入正确的用户名和密码';
    }
    if (e.status >= 500) return '服务暂时不可用，请稍后重试';
    return e.message || '登录失败，请稍后重试';
  }
  return '登录失败，请稍后重试';
}

export function LoginDialog({ open, hint, onClose, onSuccess }: Props) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const userRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);

  // 每次打开：清掉上次残留的错误/忙碌态，并自动聚焦到待填写的输入框
  useEffect(() => {
    if (!open) return;
    setError(null); setBusy(false);
    const t = setTimeout(() => {
      if (username.trim()) passRef.current?.focus(); else userRef.current?.focus();
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const submit = async () => {
    if (busy) return;
    const u = username.trim();
    if (!u) { setError('请输入用户名'); userRef.current?.focus(); return; }
    if (!password) { setError('请输入密码'); passRef.current?.focus(); return; }
    setBusy(true); setError(null);
    try {
      const d = await api.login(u, password);
      onSuccess(d.username, d.role);
      onClose();
      setPassword('');
    } catch (e) {
      setError(loginErrorText(e));
      // 账号或密码错误：清空密码并聚焦，方便直接重输
      if (e instanceof ApiClientError && e.status === 401) {
        setPassword('');
        // 等 busy 复位（输入框重新可用）后再聚焦
        setTimeout(() => passRef.current?.focus(), 0);
      }
    } finally { setBusy(false); }
  };

  const onEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); void submit(); }
  };

  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal login-modal">
        <div className="modal-head">
          <div><div className="modal-title">🔑 操作员登录</div>{SHOW_HELP_TEXT && <div className="modal-sub">大屏只读展示无需登录；管理员可编辑配置与控制风机，普通用户仅可查看</div>}</div>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body form-grid">
          {hint && <div className="login-hint">{hint}</div>}
          <label>用户名<input ref={userRef} value={username} disabled={busy} maxLength={64} autoComplete="username"
            onChange={e => { setUsername(e.target.value); if (error) setError(null); }} onKeyDown={onEnter} /></label>
          <label>密码<input ref={passRef} type="password" value={password} disabled={busy} maxLength={128} autoComplete="current-password"
            onChange={e => { setPassword(e.target.value); if (error) setError(null); }} onKeyDown={onEnter} /></label>
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="modal-actions"><button className="btn" disabled={busy} onClick={onClose}>取消</button><button className="btn primary" disabled={busy} onClick={() => void submit()}>{busy ? '登录中…' : '登录'}</button></div>
        </div>
      </div>
    </div>
  );
}