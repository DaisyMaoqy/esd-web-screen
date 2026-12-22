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
  /** 报警声开关（点了会同时解锁浏览器音频） */
  soundOn: boolean;
  soundReady: boolean;
  onToggleSound: () => void;
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
const nowText = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${WEEK[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

export function Header({ snapshot, conn, authed, role, onOpenConfig, onOpenLinks, onOpenUsers, onOpenAlarms, onOpenLogin, onLogout, soundOn, soundReady, onToggleSound }: Props) {
  const [clock, setClock] = useState(nowText());
  useEffect(() => {
    const t = window.setInterval(() => setClock(nowText()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const label = conn === 'online' ? '系统在线 · 数据同步' : conn === 'connecting' ? '连接中…' : '离线 · 正在重连';
  // 登录态以鉴权结果为准（不是连接状态）：未登录隐藏告警记录，任意角色登录后都显示
  const isLogin = authed;
  const isAdmin = role === 'admin';
  return (
    <div className="header">
      <div className="h-left">
        <div className="clock">{clock}</div>
      </div>
      <div className="title">中科飞龙（广州）静电监控系统<span /></div>
      <div className="h-right">
        {/* 报警声开关对所有人可见：报警时按等级响，点一下静音；首次点击同时解锁浏览器音频 */}
        <button
          className={`top-btn sound-btn ${soundOn ? '' : 'muted'}`}
          onClick={onToggleSound}
          title={soundOn
            ? (soundReady ? '报警时按等级发声，点击静音' : '点击后启用报警声（浏览器需一次交互才能播放）')
            : '当前静音，点击开启报警声'}
        >
          {soundOn ? (soundReady ? '🔊 报警声' : '🔈 报警声') : '🔇 静音'}
        </button>
        {/* 告警记录对已登录角色开放；编辑入口仅管理员可见 */}
        {isLogin && (
          <button className="top-btn" onClick={onOpenAlarms}>📋 告警记录</button>
        )}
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
