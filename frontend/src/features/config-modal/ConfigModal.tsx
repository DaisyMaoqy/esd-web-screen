import { useEffect, useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import type { FanConfig, FanConfigInput, GlobalConfig, RelayTestResult, ScreenSnapshot } from '../../types/domain.js';
import { ParamStateHint } from './ParamStateHint.js';
import { SHOW_HELP_TEXT } from '../../core/uiFlags.js';
import { durationText } from '../../core/format.js';
import { alarmSound, type SoundLevel } from '../alarm-sound/alarmSound.js';

interface Props {
  open: boolean;
  onClose: () => void;
  snapshot: ScreenSnapshot | null;
  authed: boolean;
  onNeedLogin: (hint?: string) => void;
  onNotify: (msg: string | null) => void;
}

const DEFAULT_GLOBAL: GlobalConfig = {
  levels: { level1: 200, level2: 600, level3: 1300 },
  // 声音提醒默认开启：报警必须能听到，与后端 DEFAULT_GLOBAL_CONFIG 保持一致
  buzzer: { enabled: true, lv1: true, lv2: true, lv3: true },
};
const clockText = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString('zh-CN', { hour12: false });
};
/** liveIo.ageMs 同样是「距今多长」的时长，走 durationText */
const agoLabel = (ms: number | null): string => ms === null ? '从未上报' : durationText(ms);
const thresholdModeLabel = (mode?: string | null): string => {
  if (mode === 'manual') return '本机手动阈值';
  if (mode === 'follow-alarm-level3') return '跟随三级报警值';
  return '未上报';
};
const dash = (value: string | number | boolean | null | undefined): string => {
  if (value === null || value === undefined || value === '') return '--';
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
};
/** 默认模拟模式：只记录不驱动，避免误动作真实设备 */
const DEFAULT_FAN: FanConfigInput = {
  enabled: true, autoMode: false, startThresholdV: 500, stopThresholdV: 200,
  relay: { enabled: false, host: '', port: 3022, slaveId: 1, doChannel: 1, reverseDirection: false },
};

/** 配置弹窗：保留全局阈值 / 声音提醒，新增「点位风机配置」（开关 + 阈值 + 继电器设置） */
export function ConfigModal({ open, onClose, snapshot, authed, onNeedLogin, onNotify }: Props) {
  const [globalCfg, setGlobalCfg] = useState<GlobalConfig>(DEFAULT_GLOBAL);
  const [fanConfigs, setFanConfigs] = useState<FanConfig[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<FanConfigInput>(DEFAULT_FAN);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<RelayTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null); setTestResult(null);
    Promise.all([api.getConfig(), api.getFanConfigs()]).then(([g, list]) => {
      setGlobalCfg(g); setFanConfigs(list);
      const id = list[0]?.pointId ?? snapshot?.points[0]?.id ?? '';
      setSelectedId(id);
      const hit = list.find(c => c.pointId === id);
      setDraft(hit ? {
        enabled: hit.enabled, autoMode: hit.autoMode,
        startThresholdV: hit.startThresholdV, stopThresholdV: hit.stopThresholdV, relay: hit.relay,
      } : DEFAULT_FAN);
    }).catch(e => setError(friendlyError(e)));
  }, [open, snapshot?.points.length]);

  if (!open) return null;

  const pickPoint = (id: string) => {
    setSelectedId(id); setTestResult(null);
    const hit = fanConfigs.find(c => c.pointId === id);
    setDraft(hit ? {
      enabled: hit.enabled, autoMode: hit.autoMode,
      startThresholdV: hit.startThresholdV, stopThresholdV: hit.stopThresholdV, relay: hit.relay,
    } : DEFAULT_FAN);
  };

  const setRelay = (k: keyof FanConfigInput['relay'], v: number | boolean | string) => {
    setTestResult(null);
    setDraft(d => ({ ...d, relay: { ...d.relay, [k]: v } as FanConfigInput['relay'] }));
  };

  /** 前置校验与后端 zod 同口径，减少无谓往返 */
  const validate = (): string | null => {
    const { level1, level2, level3 } = globalCfg.levels;
    if (!(level1 > 0 && level1 < level2 && level2 < level3 && level3 <= 3000)) return '全局阈值须满足 0 < 一级 < 二级 < 三级 ≤ 3000';
    // 实时点位的运行状态/阈值/继电器都是只读回填，参数以设备侧为准，不做风机参数校验
    if (isLivePoint) return null;
    if (draft.startThresholdV <= draft.stopThresholdV) return '启动阈值须大于停止阈值（滞回，避免继电器抖动）';
    const r = draft.relay;
    if (r.enabled && !r.host.trim()) return '启用真实继电器时必须填写串口服务器 IP';
    if (!Number.isInteger(r.port) || r.port < 1 || r.port > 65535) return '端口须为 1~65535';
    if (!Number.isInteger(r.slaveId) || r.slaveId < 1 || r.slaveId > 247) return 'Modbus 从站地址须为 1~247';
    if (!Number.isInteger(r.doChannel) || r.doChannel < 1 || r.doChannel > 4) return 'DO 路号须为 1~4';
    if (!selectedId) return '请先选择一个点位';
    return null;
  };

  const testConnection = async () => {
    const bad = validate();
    if (bad) { setError(bad); return; }
    if (!authed) { onNeedLogin('测试/保存配置需要管理员登录'); return; }
    setTesting(true); setError(null); setTestResult(null);
    try {
      setTestResult(await api.testRelay(selectedId, draft.relay));
    } catch (e) { setError(friendlyError(e)); }
    finally { setTesting(false); }
  };

  const save = async () => {
    const bad = validate();
    if (bad) { setError(bad); return; }
    if (!authed) { onNeedLogin('保存配置需要管理员登录'); return; }
    setSaving(true); setError(null);
    try {
      await api.saveConfig(globalCfg);
      // 实时点位的风机参数是只读回填（设备侧维护）：保存时原样写回，别把回填值当用户改动；
      // 本机尚无记录时，启用状态跟随上游 DO 绑定事实，不用本地默认 true 顶成「已启用」。
      const stored = fanConfigs.find(c => c.pointId === selectedId);
      const payload: FanConfigInput = isLivePoint
        ? {
            ...(stored ?? { ...DEFAULT_FAN, enabled: liveFanBound }),
            relay: stored?.relay ?? draft.relay,
          }
        : draft;
      const saved = await api.saveFanConfig(selectedId, payload);
      setFanConfigs(list => [...list.filter(c => c.pointId !== saved.pointId), saved]);
      onNotify('配置已保存并立即生效（无需重启）');
      // 让大屏的报警声立刻按新开关生效，不用等下一轮轮询
      window.dispatchEvent(new Event('esd:config-saved'));
      onClose();
    } catch (e) { setError(friendlyError(e)); }
    finally { setSaving(false); }
  };

  /**
   * 试听：按当前勾选的最高等级播一轮，和大屏实际报警音完全一致。
   * 表单里的「总开关」没勾（或一个等级都没勾）时不发声——否则用户会觉得总开关没生效。
   */
  const beepLevel: SoundLevel | null = !globalCfg.buzzer.enabled
    ? null
    : globalCfg.buzzer.lv3 ? 3 : globalCfg.buzzer.lv2 ? 2 : globalCfg.buzzer.lv1 ? 1 : null;
  const tryBeep = () => {
    if (beepLevel === null) return;
    void alarmSound.unlock().then(ok => { if (ok) alarmSound.play(beepLevel); });
  };

  const point = snapshot?.points.find(p => p.id === selectedId);
  // 下拉选项保留全部接入点位：在线置顶、离线置后（稳定排序，组内保持原序），并在选项里标出在线/离线
  const sortedPoints = [...(snapshot?.points ?? [])].sort((a, b) => Number(b.online) - Number(a.online));
  const topology = snapshot?.topology;
  /**
   * 点位来源决定继电器模块形态：
   * - 真实点位（上位机实时采集，`simulated` 为假）→ 只读展示它的「继电器实时状态」，参数在设备侧维护；
   * - 链路（串口）配置出来的点位（`simulated` 为真）→ 展示「继电器配置」表单，人工登记地址与 DO 路号。
   */
  const isLivePoint = Boolean(point && !point.simulated);
  const liveSensor = isLivePoint
    ? topology?.links.flatMap(l => l.sensors).find(s => s.id === selectedId)
    : undefined;
  const liveIo = liveSensor?.ioDevice
    ? topology?.ioDevices.find(io => `${io.ip}:${io.port}` === liveSensor.ioDevice)
    : undefined;
  const liveCh = liveSensor?.doChannel ?? null;
  /** 真实采集点位：是否已在采集程序上配置继电器联动，只以上游 DO 绑定（DO 路号/IO 设备）为准 */
  const liveFanBound = liveCh !== null || Boolean(liveSensor?.ioDevice);
  const liveFanLabel = liveFanBound ? '已启用' : '未配置';
  const liveOn = Boolean(liveIo?.do[(liveCh ?? 1) - 1]);
  const liveBinding = liveCh ? liveIo?.bindings.find(b => b.channel === liveCh) : undefined;
  const isActiveDeviceChannel = liveCh !== null && liveIo?.thresholdChannel === liveCh;
  const liveStartThreshold = liveBinding?.threshold
    ?? (isActiveDeviceChannel ? liveIo?.threshold : null)
    ?? null;
  const liveStopThreshold = liveBinding?.stopThreshold
    ?? (isActiveDeviceChannel ? liveIo?.stopThreshold : null)
    ?? null;
  const liveThresholdMode = liveBinding?.thresholdMode
    ?? (isActiveDeviceChannel ? (liveIo?.thresholdMode ?? liveIo?.thresholdSource) : null)
    ?? null;

  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal config-modal">
        <div className="modal-head">
          <div><div className="modal-title">⚙ 系统配置</div>{SHOW_HELP_TEXT && <div className="modal-sub">全局报警阈值 · 声音提醒 · 点位风机（开关 / 阈值 / 继电器设置）</div>}</div>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body cfg-body">
          <ParamStateHint />

          <section className="cfg-section">
            <div className="cfg-title">全局默认报警阈值（V）{SHOW_HELP_TEXT && <span>量程 ±3000V，按绝对值判级</span>}</div>
            <div className="cfg-row">
              <label>一级(黄)<input type="number" min={1} max={3000} value={globalCfg.levels.level1} onChange={e => setGlobalCfg(c => ({ ...c, levels: { ...c.levels, level1: Number(e.target.value) } }))} /></label>
              <label>二级(橙)<input type="number" min={1} max={3000} value={globalCfg.levels.level2} onChange={e => setGlobalCfg(c => ({ ...c, levels: { ...c.levels, level2: Number(e.target.value) } }))} /></label>
              <label>三级(红)<input type="number" min={1} max={3000} value={globalCfg.levels.level3} onChange={e => setGlobalCfg(c => ({ ...c, levels: { ...c.levels, level3: Number(e.target.value) } }))} /></label>
            </div>
          </section>

          <section className="cfg-section">
            <div className="cfg-title">声音提醒{SHOW_HELP_TEXT && <span>报警触发时按等级节奏提示</span>}</div>
            <div className="cfg-row wrap">
              <label className="chk"><input type="checkbox" checked={globalCfg.buzzer.enabled} onChange={e => setGlobalCfg(c => ({ ...c, buzzer: { ...c.buzzer, enabled: e.target.checked } }))} />总开关</label>
              <label className="chk"><input type="checkbox" checked={globalCfg.buzzer.lv1} onChange={e => setGlobalCfg(c => ({ ...c, buzzer: { ...c.buzzer, lv1: e.target.checked } }))} />一级(黄)</label>
              <label className="chk"><input type="checkbox" checked={globalCfg.buzzer.lv2} onChange={e => setGlobalCfg(c => ({ ...c, buzzer: { ...c.buzzer, lv2: e.target.checked } }))} />二级(橙)</label>
              <label className="chk"><input type="checkbox" checked={globalCfg.buzzer.lv3} onChange={e => setGlobalCfg(c => ({ ...c, buzzer: { ...c.buzzer, lv3: e.target.checked } }))} />三级(红)</label>
              <button
                className="btn"
                onClick={tryBeep}
                disabled={beepLevel === null}
                title={!globalCfg.buzzer.enabled
                  ? '「总开关」未勾选：报警声已关闭，试听不发声'
                  : beepLevel === null ? '未勾选任何报警等级：试听不发声' : '按已勾选的最高等级试听一轮'}
              >🔔 试听</button>
            </div>
          </section>

          <section className="cfg-section grow">
            <div className="cfg-title">点位风机配置{SHOW_HELP_TEXT && <span>开关 · 启停阈值 · 继电器设置</span>}</div>
            <div className="cfg-point-pick">
              <label>选择点位
                <select value={selectedId} onChange={e => pickPoint(e.target.value)}>
                  {sortedPoints.map(p => (
                    <option key={p.id} value={p.id} className={p.online ? 'opt-on' : 'opt-off'}>
                      {p.area} · {p.name || p.code} · {p.simulated ? '链路配置' : '实时采集'} · {p.online ? '在线' : '离线'}
                    </option>
                  ))}
                </select>
              </label>
              {point && (
                <span className="cfg-point-meta">
                  来源：{point.simulated ? '链路（串口）配置' : '上位机实时采集'} · 当前状态：{point.fanLabel} · 电场值 {point.fieldV.toFixed(1)}V
                </span>
              )}
            </div>

            <div className="cfg-grid">
              <div className="cfg-group">
                <div className="cfg-group-title">{isLivePoint ? '运行状态（只读回填）' : '运行状态开关'}</div>
                {isLivePoint ? (
                  <div className="cfg-ro">
                    <div className="cfg-ro-row"><i>该点位风机</i><em className={liveFanBound ? 'on' : 'off'}>{liveFanLabel}</em></div>
                    {/* 当前只有「按阈值自动联动」这一种；远程手动控制要下发指令，尚未开放 */}
                    <div className="cfg-ro-row"><i>联动方式</i><em>按阈值自动联动（60s 节流）</em></div>
                    {/* 阈值以设备侧上报为准（与右侧「继电器实时状态」同源），不再用网页默认值冒充 */}
                    <div className="cfg-ro-row"><i>启动阈值</i><em className="mono">{liveStartThreshold != null ? `${liveStartThreshold} V` : '--'}</em></div>
                    <div className="cfg-ro-row"><i>停止阈值</i><em className="mono">{liveStopThreshold != null ? `${liveStopThreshold} V` : '--'}</em></div>
                    <div className="cfg-ro-row"><i>阈值来源</i><em>{thresholdModeLabel(liveThresholdMode)}</em></div>
                    <div className="cfg-note">该点位由上位机实时采集：运行状态与启停阈值以设备侧为准，网页只回填显示当前值，不在此修改。阈值来源为“跟随三级报警”时，启动线由桌面端报警配置联动生成；停止阈值未上报时显示“--”。传感器的三级报警阈值见「点位详情 → 设备统计」，不在此处重复。</div>
                  </div>
                ) : <>
                  <label className="chk"><input type="checkbox" checked={draft.enabled} onChange={e => setDraft(d => ({ ...d, enabled: e.target.checked }))} />启用该点位风机（停用后拒绝一切控制命令）</label>
                  <label className="chk"><input type="checkbox" checked={draft.autoMode} onChange={e => setDraft(d => ({ ...d, autoMode: e.target.checked }))} />按阈值自动联动（默认关闭，60s 节流）</label>
                  <label>启动阈值(V)<input type="number" min={1} max={3000} value={draft.startThresholdV} onChange={e => setDraft(d => ({ ...d, startThresholdV: Number(e.target.value) }))} /></label>
                  <label>停止阈值(V)<input type="number" min={0} max={3000} value={draft.stopThresholdV} onChange={e => setDraft(d => ({ ...d, stopThresholdV: Number(e.target.value) }))} /></label>
                </>}
              </div>

              <div className="cfg-group relay-group">
                <div className="cfg-group-title">{isLivePoint ? '继电器实时状态' : '继电器配置'}</div>

                {isLivePoint && (
                  <div className="cfg-live">
                    <div className="cfg-live-head">
                      <span className="cfg-live-title">🔌 本点位继电器（MQTT 实时上报）</span>
                      {topology && <span className="cfg-live-ts">更新于 {clockText(topology.ts)}</span>}
                    </div>
                    {!liveSensor && <div className="cfg-live-empty">暂未收到该点位的 IO 绑定信息（上位机未上报 DO 映射）</div>}
                    {liveSensor && liveCh === null && <div className="cfg-live-empty">该点位未绑定继电器（DO 路），风机由设备侧直接控制</div>}
                    {liveSensor && liveCh !== null && (
                      <div className={`cfg-live-io ${liveIo && liveIo.connected && !liveIo.stale ? '' : 'off'}`}>
                        <div className="cfg-live-io-head">
                          <span className={`lk-live-dot ${liveIo && liveIo.connected && !liveIo.stale ? 'on' : 'off'}`} />
                          <span className="cfg-live-addr">{liveIo ? `${liveIo.ip}:${liveIo.port}` : (liveSensor.ioDevice ?? 'IO 设备待上报')}</span>
                          <span className={`lk-live-badge ${liveIo?.connected ? 'ok' : 'bad'}`}>{liveIo ? (liveIo.connected ? '已连接' : '未连接') : '未上报'}</span>
                          <span className="cfg-live-age">{liveIo ? (liveIo.stale ? '状态已过期' : `更新 ${agoLabel(liveIo.ageMs)}`) : '—'}</span>
                        </div>
                        <div className="cfg-live-doch">
                          <div className={`cfg-live-do ${liveOn ? 'on' : ''} mine`}>
                            <span className="cfg-live-do-name">DO{liveCh}</span>
                            <span className="cfg-live-do-state">{liveOn ? '开' : '关'}</span>
                            <span className="cfg-live-do-bind">本点位风机</span>
                            {liveBinding?.threshold != null && <span className="cfg-live-do-th">阈值 {liveBinding.threshold}V</span>}
                          </div>
                        </div>
                        <div className="cfg-ro cfg-live-params">
                          <div className="cfg-ro-row"><i>从站地址</i><em className="mono">{dash(liveIo?.slaveId)}</em></div>
                          <div className="cfg-ro-row"><i>DO 路号</i><em className="mono">{dash(liveIo?.channel ?? liveCh)}</em></div>
                          <div className="cfg-ro-row"><i>常闭反转</i><em>{dash(liveIo?.invertLogic ?? liveIo?.reverseDirection)}</em></div>
                          <div className="cfg-ro-row"><i>继电器启用</i><em>{dash(liveIo?.enabled)}</em></div>
                          <div className="cfg-ro-row"><i>连接超时</i><em className="mono">{liveIo?.connectTimeoutMs != null ? `${liveIo.connectTimeoutMs} ms` : '--'}</em></div>
                          <div className="cfg-ro-row"><i>重连间隔</i><em className="mono">{liveIo?.reconnectMs != null ? `${liveIo.reconnectMs} ms` : '--'}</em></div>
                        </div>
                      </div>
                    )}
                    <div className="cfg-note">该点位是上位机实时采集的真实风机：继电器地址、从站、DO 路号、常闭逻辑和超时参数由桌面端/设备侧决定，网页只读展示实时状态与动作结果，不在此修改。</div>
                  </div>
                )}

                {!isLivePoint && <>
                <div className="cfg-note">该点位来自链路（串口）配置，尚无真实继电器反馈：按现场接线登记串口服务器地址与 DO 路号。保存后立即生效，无需重启；切换前会先安全停机。可先点「测试连接」确认网络通畅。</div>

                <div className="cfg-field">
                  <label className="chk"><input type="checkbox" checked={draft.relay.enabled} onChange={e => setRelay('enabled', e.target.checked)} />启用真实继电器</label>
                  <small>关闭则回到模拟模式（只记录命令、更新大屏，不驱动设备）</small>
                </div>
                <div className="cfg-field">
                  <label>服务器 IP<input value={draft.relay.host} maxLength={64} placeholder="192.168.1.233" onChange={e => setRelay('host', e.target.value)} /></label>
                  <small>串口服务器（如 SLK-S508R）的 IP 地址</small>
                </div>
                <div className="cfg-field">
                  <label>端口<input type="number" min={1} max={65535} value={draft.relay.port} onChange={e => setRelay('port', Number(e.target.value))} /></label>
                  <small>开关量 IO 端口，默认 3022</small>
                </div>
                <div className="cfg-field">
                  <label>DO 路号<input type="number" min={1} max={4} value={draft.relay.doChannel} onChange={e => setRelay('doChannel', Number(e.target.value))} /></label>
                  <small>风机接在第几路继电器输出（1~4）；同一串口服务器下不可重复</small>
                </div>
                <div className="cfg-field">
                  <label>从站地址<input type="number" min={1} max={247} value={draft.relay.slaveId} onChange={e => setRelay('slaveId', Number(e.target.value))} /></label>
                  <small>Modbus 从站地址，默认 1</small>
                </div>
                <div className="cfg-field">
                  <label className="chk"><input type="checkbox" checked={draft.relay.reverseDirection} onChange={e => setRelay('reverseDirection', e.target.checked)} />反转开关方向</label>
                  <small>风机接常闭触点时勾选：点「开」改为断开帧、点「关」改为闭合帧</small>
                </div>

                <div className="cfg-test">
                  <button className="btn" disabled={testing || !selectedId} onClick={testConnection}>{testing ? '探测中…' : '🔌 测试连接'}</button>
                  {testResult && (
                    <span className={testResult.reachable ? 'cfg-test-result ok' : 'cfg-test-result bad'}>
                      {testResult.reachable ? '✓' : '✕'} {testResult.message}
                      {testResult.mode === 'simulated' ? ' · 模拟模式' : ''}（{testResult.latencyMs}ms）
                    </span>
                  )}
                </div>
                </>}
              </div>
            </div>
          </section>

          <div className="modal-actions">
            <span className="form-error">{error}</span>
            {!authed && <button className="btn" onClick={() => onNeedLogin('编辑配置需要管理员登录')}>仅管理员可编辑</button>}
            <button className="btn" onClick={onClose}>关闭</button>
            <button className="btn primary" disabled={saving || !authed} onClick={save}>{saving ? '保存中…' : '💾 保存设置'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
