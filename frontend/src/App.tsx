import { useEffect, useRef, useState } from 'react';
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
  /** 会话是否已判定完（含 Cookie 静默续期）：判定完且仍无会话 → 锁屏态 */
  const [sessionReady, setSessionReady] = useState(Boolean(getAccessToken()));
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
  /** 告警条点击定位：当前需要滚动到并高亮的点位卡片 */
  const [focusPointId, setFocusPointId] = useState<string | null>(null);
  const focusTimer = useRef<number | undefined>(undefined);

  /** 定位到对应点位卡片：等本轮快照渲染出卡片后滚动到视图内，并短暂高亮；卡片不在线时回退到表格行 */
  const locatePoint = (pointId: string) => {
    setFocusPointId(pointId);
    window.clearTimeout(focusTimer.current);
    focusTimer.current = window.setTimeout(() => setFocusPointId(null), 2600);
    requestAnimationFrame(() => {
      const sel = `[data-card="${CSS.escape(pointId)}"], [data-row="${CSS.escape(pointId)}"]`;
      document.querySelector<HTMLElement>(sel)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };
  // 报警声：不同等级发不同音色/节奏；管理员点顶栏按钮 = 改配置里的总开关，其他人只在本地静音

  useEffect(() => {
    const off = onAuthChange((t, r) => { setAuthed(Boolean(t)); setRole(r); });
    // 刷新页面后静默续期：Cookie 里的刷新令牌换成新访问令牌，登录状态不再丢
    void bootstrapSession().finally(() => setSessionReady(true));
    return off;
  }, []);

  /**
   * 未登录锁屏：会话判定完且没有任何用户 → 界面不展示任何点位，告警条只说「系统未启用」。
   * 判定过程中（首屏续期还没回来）不锁，避免已登录用户刷新时闪一下锁屏。
   */
  const locked = sessionReady && !authed;
  const view = locked ? null : snapshot;
  useEffect(() => { if (locked) setDetailPointId(null); }, [locked]);
  // 锁屏态没有点位数据，报警声自然不触发
  const sound = useAlarmSound(view, lastAlarm, role === 'admin', pushNotice);

  // 前端按角色隐藏编辑入口；后端所有写接口另由 requireRole('admin') 强制校验
  const isAdmin = role === 'admin';
  const logout = async () => {
    try { await api.logout(); pushNotice('已退出登录，界面已锁定'); }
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
      {/* 告警播报条占位在顶栏下方，不再以浮层压住右上角点位读数；未登录只说「系统未启用」 */}
      <Alerts snapshot={view} notice={notice} conn={conn} locked={locked} onDismiss={() => pushNotice(null)} onLocate={locatePoint} />
      <div className="main">
        <OverviewPanel overview={view?.overview} />
        <PointCards snapshot={view} authed={isAdmin} locked={locked} onNeedLogin={openLogin}
          onNotify={pushNotice} onOpenDetail={setDetailPointId} focusPointId={focusPointId} />
      </div>
      <div className="bottom">
        <RealtimeTable snapshot={view} locked={locked} onOpenDetail={setDetailPointId} />
        <OfflineTable snapshot={view} locked={locked} onOpenDetail={setDetailPointId} />
      </div>
      <ConfigModal open={configOpen} onClose={() => setConfigOpen(false)} snapshot={snapshot}
        authed={isAdmin} onNeedLogin={openLogin} onNotify={pushNotice} />
      <LinkConfigModal open={linksOpen} onClose={() => setLinksOpen(false)} snapshot={snapshot}
        authed={isAdmin} onNeedLogin={openLogin} onNotify={pushNotice} />
      <UserManageModal open={usersOpen} onClose={() => setUsersOpen(false)} onNotify={pushNotice} />
      <AlarmRecordsModal open={alarmsOpen} onClose={() => setAlarmsOpen(false)} snapshot={snapshot} />
      {/* 登录成功不再往播报条塞提示：顶栏的「已登录用户名/角色」本身就是结果，播报条留给告警 */}
      <LoginDialog open={loginOpen} hint={loginHint} onClose={closeLogin} onSuccess={() => {}} />
      <PointDetailModal pointId={detailPointId} snapshot={view}
        onClose={() => setDetailPointId(null)} onNotify={pushNotice} />
    </div>
  );
}
