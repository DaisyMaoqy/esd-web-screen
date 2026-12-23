import { useEffect, useState } from 'react';
import { useScreenData } from './core/useSnapshot.js';
import { api, bootstrapSession, friendlyError, getAccessToken, getRole, onAuthChange } from './api/client.js';
import type { UserRole } from './types/domain.js';
import { Header } from './features/header/Header.js';
import { OverviewPanel } from './features/overview/Overview.js';
import { PointCards } from './features/point-cards/PointCards.js';
import { RealtimeTable } from './features/realtime-table/RealtimeTable.js';
import { OfflineTable } from './features/offline-table/OfflineTable.js';
import { ConfigModal } from './features/config-modal/ConfigModal.js';
import { LinkConfigModal } from './features/link-config/LinkConfigModal.js';
import { LoginDialog } from './features/fan-control/LoginDialog.js';
import { UserManageModal } from './features/users/UserManageModal.js';
import { Alerts } from './features/alerts/Alerts.js';
import { AlarmRecordsModal } from './features/alerts/AlarmRecordsModal.js';
import { PointDetailModal } from './features/point-detail/PointDetailModal.js';
import { useAlarmSound } from './features/alarm-sound/useAlarmSound.js';

/** 版面与原型《静电监控系统大屏(1).html》一致：顶栏 / 图例 / 左概况+六卡片 / 底部双表 */
export default function App() {
  const { snapshot, conn, notice, pushNotice, lastAlarm } = useScreenData();
  const [authed, setAuthed] = useState(Boolean(getAccessToken()));
  const [role, setRole] = useState<UserRole | null>(getRole());
  const [configOpen, setConfigOpen] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [usersOpen, setUsersOpen] = useState(false);
  const [alarmsOpen, setAlarmsOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginHint, setLoginHint] = useState<string | null>(null);
  // 打开登录弹窗：从受限操作跳转时带上场景说明（如「编辑配置需要管理员登录」）
  const openLogin = (hint?: string) => { setLoginHint(hint ?? null); setLoginOpen(true); };
  const closeLogin = () => { setLoginOpen(false); setLoginHint(null); };
  const [detailPointId, setDetailPointId] = useState<string | null>(null);
  // 报警声：不同等级发不同音色/节奏；管理员点顶栏按钮 = 改配置里的总开关，其他人只在本地静音
  const sound = useAlarmSound(snapshot, lastAlarm, role === 'admin', pushNotice);

  useEffect(() => {
    const off = onAuthChange((t, r) => { setAuthed(Boolean(t)); setRole(r); });
    // 刷新页面后静默续期：Cookie 里的刷新令牌换成新访问令牌，登录状态不再丢
    void bootstrapSession();
    return off;
  }, []);

  // 前端按角色隐藏编辑入口；后端所有写接口另由 requireRole('admin') 强制校验
  const isAdmin = role === 'admin';
  const logout = async () => {
    try { await api.logout(); pushNotice('已退出登录，切换为只读展示'); }
    catch (e) { pushNotice(friendlyError(e)); }
  };

  return (
    <div className="screen">
      <Header snapshot={snapshot} conn={conn} authed={authed} role={role}
        onOpenConfig={() => setConfigOpen(true)} onOpenLinks={() => setLinksOpen(true)}
        onOpenUsers={() => setUsersOpen(true)} onOpenAlarms={() => setAlarmsOpen(true)}
        onOpenLogin={() => openLogin()} onLogout={() => void logout()}
        soundOn={sound.soundOn} soundServerOn={sound.serverOn} soundReady={sound.ready} soundCanEdit={sound.canEdit}
        soundBusy={sound.pending} onToggleSound={() => void sound.toggle()} />
      {/* 告警播报条占位在顶栏下方，不再以浮层压住右上角点位读数 */}
      <Alerts snapshot={snapshot} notice={notice} conn={conn} lastAlarm={lastAlarm} onDismiss={() => pushNotice(null)} />
      <div className="main">
        <OverviewPanel overview={snapshot?.overview} />
        <PointCards snapshot={snapshot} authed={isAdmin} onNeedLogin={openLogin}
          onNotify={pushNotice} onOpenDetail={setDetailPointId} />
      </div>
      <div className="bottom">
        <RealtimeTable snapshot={snapshot} onOpenDetail={setDetailPointId} />
        <OfflineTable snapshot={snapshot} />
      </div>
      <ConfigModal open={configOpen} onClose={() => setConfigOpen(false)} snapshot={snapshot}
        authed={isAdmin} onNeedLogin={openLogin} onNotify={pushNotice} />
      <LinkConfigModal open={linksOpen} onClose={() => setLinksOpen(false)} snapshot={snapshot}
        authed={isAdmin} onNeedLogin={openLogin} onNotify={pushNotice} />
      <UserManageModal open={usersOpen} onClose={() => setUsersOpen(false)} onNotify={pushNotice} />
      <AlarmRecordsModal open={alarmsOpen} onClose={() => setAlarmsOpen(false)} snapshot={snapshot} />
      <LoginDialog open={loginOpen} hint={loginHint} onClose={closeLogin}
        onSuccess={(name, r) => pushNotice(`${name} 已登录（${r === 'admin' ? '管理员：可编辑配置与控制风机' : '普通用户：只读展示，不能编辑'}）`)} />
      <PointDetailModal pointId={detailPointId} snapshot={snapshot}
        onClose={() => setDetailPointId(null)} onNotify={pushNotice} />
    </div>
  );
}
