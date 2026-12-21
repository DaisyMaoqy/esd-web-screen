import { useEffect, useState } from 'react';
import type { ScreenSnapshot, UserRole } from '../../types/domain.js';
import type { ConnState } from '../../api/stream.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  conn: ConnState;
  authed: boolean;
  role: UserRole | null;
  onOpenConfig: () => void;
  onOpenLinks: () => void;
  onOpenUsers: () => void;
  onOpenAlarms: () => void;
  onOpenLogin: () => void;
  onLogout: () => void;
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
const nowText = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${WEEK[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

export function Header({ snapshot, conn, authed, role, onOpenConfig, onOpenLinks, onOpenUsers, onOpenAlarms, onOpenLogin, onLogout }: Props) {
  const [clock, setClock] = useState(nowText());
  useEffect(() => {
    const t = window.setInterval(() => setClock(nowText()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const label = conn === 'online' ? 'SYSTEM ONLINE · DATA SYNC' : conn === 'connecting' ? 'CONNECTING…' : 'OFFLINE · RECONNECTING';
  const isAdmin = role === 'admin';
  return (
    <div className="header">
      <div className="h-left">
        <div className="clock">{clock}</div>
        <div className="badge">待处理 <b>{snapshot?.overview.pending ?? 0}</b></div>
      </div>
      <div className="title">中科飞龙（广州）静电监控系统<span /></div>
      <div className="h-right">
        {/* 告警记录对所有角色只读开放；编辑入口仅管理员可见 */}
        <button className="top-btn" onClick={onOpenAlarms}>📋 告警记录</button>
        {isAdmin && <>
          <button className="top-btn" onClick={onOpenLinks}>🔗 链路配置</button>
          <button className="top-btn" onClick={onOpenConfig}>⚙ 配置</button>
          <button className="top-btn" onClick={onOpenUsers}>👥 用户管理</button>
        </>}
        {role === 'viewer' && <span className="role-chip">只读用户</span>}
        {authed
          ? <button className="top-btn" onClick={onLogout}>退出登录{isAdmin ? '（管理员）' : ''}</button>
          : <button className="top-btn" onClick={onOpenLogin}>登录</button>}
        <span className={`live-dot ${conn === 'online' ? '' : 'dot-off'}`} />
        <span>{label}</span>
      </div>
    </div>
  );
}
