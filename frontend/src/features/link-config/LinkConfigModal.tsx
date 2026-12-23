import { useEffect, useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import type {
  AcqChannel, AcqConfigDoc, AcqLink, AreaOption, LevelConfig, LiveSensor, LiveTopology, RelayTestResult, ScreenSnapshot,
} from '../../types/domain.js';
import { signedV, sinceText, durationText } from '../../core/format.js';
import { SHOW_HELP_TEXT } from '../../core/uiFlags.js';
import { ParamStateHint } from '../config-modal/ParamStateHint.js';

interface Props {
  open: boolean;
  onClose: () => void;
  authed: boolean;
  onNeedLogin: (hint?: string) => void;
  onNotify: (msg: string | null) => void;
  /** 实时快照：用于展示 MQTT 实时链路 / 厂区（只读），不参与编辑保存 */
  snapshot: ScreenSnapshot | null;
}

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString('zh-CN', { hour12: false });
};
/** 从站的 ageMs 是「距今多长」的时长，不是时间戳，必须走 durationText */
const agoText = (ms: number | null): string => ms === null ? '从未上报' : durationText(ms);

const DEFAULT_LEVELS: LevelConfig = { level1: 200, level2: 600, level3: 1300 };

/** 点位名称 = 厂区前缀 + 设备名（与桌面工具 splitPointLabel/joinPointLabel 同语义） */
function splitLabel(label: string, areas: AreaOption[]): { area: string; device: string } {
  const hit = areas.find(a => a.prefix && label.startsWith(a.prefix));
  return hit ? { area: hit.prefix, device: label.slice(hit.prefix.length) } : { area: '', device: label };
}

function nextLinkId(links: AcqLink[]): string {
  for (let i = 1; i < 100; i++) if (!links.some(l => l.linkId === `L${i}`)) return `L${i}`;
  return `L${Date.now().toString(36)}`;
}

function emptyLink(links: AcqLink[]): AcqLink {
  return {
    linkId: nextLinkId(links), host: '192.168.1.233', port: 4001,
    interval: 1000, timeout: 2000, retries: 1, protocol: 'rtu',
    mock: true, enabled: false, slaves: [], createdAt: new Date().toISOString(),
  };
}

function emptyChannel(link: AcqLink, all: AcqLink[]): AcqChannel {
  const slave = Math.min(247, link.slaves.reduce((m, s) => Math.max(m, s.slave), 0) + 1);
  const used = new Set(all.flatMap(l => l.slaves.map(s => s.deviceId)));
  let n = 1;
  while (used.has(`ESD-NEW-${n}`)) n++;
  return { slave, deviceId: `ESD-NEW-${n}`, label: '', levels: null, createdAt: new Date().toISOString() };
}

/** 按加入时间倒序：新配置置顶；旧数据缺省时间戳视为最早 */
const timeDesc = (a: { createdAt?: string }, b: { createdAt?: string }): number =>
  (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
function sortDoc(doc: AcqConfigDoc): AcqConfigDoc {
  return {
    ...doc,
    links: doc.links
      .map(l => ({ ...l, slaves: [...l.slaves].sort(timeDesc) }))
      .sort(timeDesc),
  };
}

const numOk = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;

/**
 * 采集链路配置弹窗：对齐桌面工具「串口服务器配置」——
 * 每条链路可配 IP/端口/间隔/超时/模拟/启用，每条从站通道可配点位名称、通道 ID 与独立阈值。
 */
export function LinkConfigModal({ open, onClose, authed, onNeedLogin, onNotify, snapshot }: Props) {
  const [draft, setDraft] = useState<AcqConfigDoc | null>(null);
  const [original, setOriginal] = useState<AcqConfigDoc | null>(null);
  const [globalLevels, setGlobalLevels] = useState<LevelConfig>(DEFAULT_LEVELS);
  const [areasOpen, setAreasOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, RelayTestResult>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null); setAreasOpen(false); setTestResults({});
    Promise.all([api.getLinks(), api.getConfig()]).then(([doc, global]) => {
      const sorted = sortDoc(structuredClone(doc));
      setDraft(sorted); setOriginal(structuredClone(doc));
      setGlobalLevels(global.levels);
    }).catch(e => setError(friendlyError(e)));
  }, [open]);

  if (!open || !draft) return null;

  const patchLink = (i: number, patch: Partial<AcqLink>) =>
    setDraft(d => d && ({ ...d, links: d.links.map((l, k) => k === i ? { ...l, ...patch } : l) }));
  const patchChannel = (li: number, ci: number, patch: Partial<AcqChannel>) =>
    setDraft(d => d && ({
      ...d,
      links: d.links.map((l, k) => k === li
        ? { ...l, slaves: l.slaves.map((s, j) => j === ci ? { ...s, ...patch } : s) }
        : l),
    }));
  const patchArea = (i: number, patch: Partial<AreaOption>) =>
    setDraft(d => d && ({ ...d, areas: d.areas.map((a, k) => k === i ? { ...a, ...patch } : a) }));

  /** 新增从站通道置顶（列表按时间倒序） */
  const addSlave = (li: number) => setDraft(d => d && ({
    ...d,
    links: d.links.map((l, k) => k === li
      ? { ...l, slaves: [emptyChannel(l, d.links), ...l.slaves] }
      : l),
  }));

  const removeLink = (i: number) => setDraft(d => d && ({ ...d, links: d.links.filter((_, k) => k !== i) }));
  const removeChannel = (li: number, ci: number) =>
    setDraft(d => d && ({
      ...d,
      links: d.links.map((l, k) => k === li ? { ...l, slaves: l.slaves.filter((_, j) => j !== ci) } : l),
    }));

  /** 与后端 zod + 业务规则同口径，避免无谓往返 */
  const validate = (): string | null => {
    const linkIds = new Set<string>();
    const deviceIds = new Map<string, string>();
    for (const l of draft.links) {
      if (linkIds.has(l.linkId)) return `链路标识「${l.linkId}」重复`;
      linkIds.add(l.linkId);
      if (!l.host.trim()) return `${l.linkId}：服务器 IP 不能为空`;
      if (!numOk(l.port, 1, 65535)) return `${l.linkId}：端口须为 1~65535`;
      if (!numOk(l.interval, 200, 600000)) return `${l.linkId}：采集间隔须为 200~600000ms`;
      if (!numOk(l.timeout, 2000, 60000)) return `${l.linkId}：超时须为 2000~60000ms`;
      const slaves = new Set<number>();
      for (const s of l.slaves) {
        if (!numOk(s.slave, 1, 247)) return `${l.linkId}：从站地址须为 1~247`;
        if (slaves.has(s.slave)) return `${l.linkId}：从站地址 ${s.slave} 重复`;
        slaves.add(s.slave);
        if (!s.deviceId.trim()) return `${l.linkId} 从站${s.slave}：通道 ID 不能为空`;
        if (!s.label.trim() || s.label.length > 32) return `${l.linkId} 从站${s.slave}：点位名称必填且最长 32 字符`;
        if (deviceIds.has(s.deviceId)) return `通道 ID「${s.deviceId}」与「${deviceIds.get(s.deviceId)}」重复`;
        deviceIds.set(s.deviceId, `${l.linkId} 从站${s.slave}`);
        if (s.levels && !(s.levels.level1 > 0 && s.levels.level1 < s.levels.level2
          && s.levels.level2 < s.levels.level3 && s.levels.level3 <= 3000)) {
          return `${l.linkId} 从站${s.slave}：独立阈值须满足 0 < 一级 < 二级 < 三级 ≤ 3000`;
        }
      }
    }
    const prefixes = new Set<string>();
    for (const a of draft.areas) {
      if (!a.prefix.trim()) return '厂区编码不能为空';
      if (prefixes.has(a.prefix)) return `厂区编码「${a.prefix}」重复`;
      prefixes.add(a.prefix);
    }
    return null;
  };

  const requireWrite = (): boolean => {
    if (!authed) { onNeedLogin('编辑链路配置需要管理员登录'); return false; }
    return true;
  };

  const testLink = async (link: AcqLink) => {
    const bad = validate();
    if (bad) { setError(bad); return; }
    if (!requireWrite()) return;
    setTestingId(link.linkId); setError(null);
    try {
      const r = await api.testLink(link.linkId, link);
      setTestResults(m => ({ ...m, [link.linkId]: r }));
    } catch (e) { setError(friendlyError(e)); }
    finally { setTestingId(null); }
  };

  const save = async () => {
    const bad = validate();
    if (bad) { setError(bad); return; }
    if (!requireWrite()) return;
    setSaving(true); setError(null);
    try {
      const doc = await api.saveLinks({ links: draft.links, areas: draft.areas });
      setDraft(structuredClone(doc)); setOriginal(structuredClone(doc));
      onNotify(`链路配置已保存并立即生效（v${doc.version}）`);
      onClose();
    } catch (e) { setError(friendlyError(e)); }
    finally { setSaving(false); }
  };

  const enabledCount = draft.links.filter(l => l.enabled).length;
  const channelCount = draft.links.reduce((n, l) => n + l.slaves.length, 0);
  // draft 保存时是排序过的，比较前把 original 也过一遍 sortDoc，否则永远判成「有改动」
  const dirty = Boolean(original) && JSON.stringify(draft) !== JSON.stringify(sortDoc(structuredClone(original as AcqConfigDoc)));
  const topology: LiveTopology | undefined = snapshot?.topology;
  const liveLinkByAddr = new Map((topology?.links ?? []).map(t => [t.linkId, t]));

  return (
    <div className="modal-mask" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal link-modal">
        <div className="modal-head">
          <div>
            <div className="modal-title">🔗 链路配置</div>
            {SHOW_HELP_TEXT && <div className="modal-sub">串口服务器采集链路 · 报警阈值 · 从站通道　|　{draft.links.length} 条链路 · {channelCount} 个传感器点位 · {enabledCount} 条启用 · v{draft.version}</div>}
          </div>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="modal-body lk-body">
          <ParamStateHint />
          {topology && (
            <section className="lk-live">
              <div className="lk-live-head">
                <span className="lk-live-title">📡 实时链路</span>
                {SHOW_HELP_TEXT && <span className="lk-live-sub">来自现场网关实时上报（sensorConfigRet / SensorData），只读</span>}
                <span className="lk-live-ts">更新于 {clock(topology.ts)}</span>
              </div>
              {topology.links.length === 0 && <div className="lk-live-empty">暂未收到实时数据</div>}
              {topology.links.map(link => (
                <div className="lk-live-link" key={link.linkId}>
                  <div className="lk-live-link-head">
                    <span className={`lk-live-dot ${link.online > 0 ? 'on' : 'off'}`} />
                    <span className="lk-live-addr">{link.linkId}</span>
                    <span className={`lk-live-badge ${link.online > 0 ? 'ok' : 'bad'}`}>{link.online > 0 ? `在线 ${link.online}/${link.total}` : `离线 ${link.total}`}</span>
                  </div>
                  <div className="lk-live-sensors">
                    {link.sensors.map((s: LiveSensor) => (
                      <div className={`lk-live-sensor ${s.online ? '' : 'off'}`} key={s.id}>
                        <span className={`lk-live-dot ${s.online ? 'on' : 'off'}`} />
                        <span className="lk-live-name">{s.name}</span>
                        <span className="lk-live-id">{s.sensorNumber ?? s.id}</span>
                        <span className="lk-live-kv">厂区<b>{s.lineId || '—'}</b></span>
                        <span className="lk-live-kv">从站<b>{s.addr ?? '—'}</b></span>
                        <span className="lk-live-kv">型号<b>{s.deviceType || '—'}</b></span>
                        <span className="lk-live-kv">{s.online ? '实时值' : '最后值'}<b>{s.valueV === null ? '—' : `${signedV(s.valueV)} V`}</b></span>
                        <span className="lk-live-kv" title="设备侧上报的风机启动/停止阈值（analogIoBindingsRet.threshold / stopThreshold）；没上报就写未上报，不用网页默认值冒充">
                          风机阈值<b>{s.fanStartV != null || s.fanStopV != null ? `${s.fanStartV ?? '—'} / ${s.fanStopV ?? '—'} V` : '未上报'}</b>
                        </span>
                        <span className="lk-live-kv">阈值来源<b>{s.fanThresholdMode === 'follow-alarm-level3' ? '跟随三级报警' : s.fanThresholdMode === 'manual' ? '手动阈值' : '未上报'}</b></span>
                        <span className="lk-live-kv" title="上位机该传感器上报的三级报警阈值（sensorConfigRet.alarmLevels）：上报了判级以它为准，没上报则按链路独立阈值 / 全局阈值判级">
                          报警阈值<b>{s.alarmLevels ? `${s.alarmLevels.level1} / ${s.alarmLevels.level2} / ${s.alarmLevels.level3} V` : '未上报'}</b>
                        </span>
                        <span className="lk-live-kv">DO 绑定<b>{s.doChannel ? `DO${s.doChannel} · ${s.ioDevice ?? '—'}` : '未绑定'}</b></span>
                        <span className={`lk-live-age ${s.online ? '' : 'off'}`}>{s.online ? '在线' : '离线'} · {agoText(s.ageMs)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              {topology.areas.length > 0 && (
                <div className="lk-live-areas">
                  <span className="lk-live-areas-title">实时厂区</span>
                  {topology.areas.map(a => (
                    <span key={a.code} className={`lk-live-chip ${a.online > 0 ? 'ok' : 'bad'}`}>
                      {a.code} · {a.online > 0 ? `在线 ${a.online}/${a.total}` : `离线 ${a.total}`}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}
          <div className="lk-toolbar">
            {SHOW_HELP_TEXT && <span className="lk-hint">内容在弹窗内滚动即可看全；每条链路标题栏常驻「＋ 添加从站」；「独立阈值」勾选后覆盖全局报警阈值</span>}
            <button className="btn" onClick={() => setAreasOpen(v => !v)}>🏭 厂区管理</button>
            <button className="btn" onClick={() => setDraft(d => d && ({ ...d, links: [emptyLink(d.links), ...d.links] }))}>＋ 添加链路</button>
          </div>

          {areasOpen && (
            <section className="lk-areas">
              <div className="lk-areas-title">厂区管理<span>点位名称 = 厂区编码 + 设备名；下拉显示编码（去掉尾部短横线）</span></div>
              {topology && (
                <div className="lk-live-areas in-areas">
                  <span className="lk-live-areas-title">实时厂区（MQTT）</span>
                  {topology.areas.length === 0
                    ? <span className="lk-live-empty">暂无实时厂区上报</span>
                    : topology.areas.map(a => (
                      <span key={a.code} className={`lk-live-chip ${a.online > 0 ? 'ok' : 'bad'}`}>
                        {a.code} · 点位 {a.total} · 在线 {a.online}
                      </span>
                    ))}
                </div>
              )}
              {draft.areas.map((a, i) => (
                <div className="lk-area-row" key={i}>
                  <label>编码<input value={a.prefix} maxLength={16} onChange={e => patchArea(i, { prefix: e.target.value })} /></label>
                  <label>名称<input value={a.name} maxLength={32} onChange={e => patchArea(i, { name: e.target.value })} /></label>
                  <button className="btn danger" onClick={() => setDraft(d => d && ({ ...d, areas: d.areas.filter((_, k) => k !== i) }))}>删除</button>
                </div>
              ))}
              <button className="btn" onClick={() => setDraft(d => d && ({ ...d, areas: [...d.areas, { prefix: '', name: '' }] }))}>＋ 添加厂区</button>
            </section>
          )}

          {draft.links.length === 0 && <div className="lk-empty">暂无链路，点右上角「＋ 添加链路」</div>}

          {draft.links.map((l, li) => {
            const disabled = !l.enabled;
            return (
              <section className={`lk-card ${disabled ? 'lk-disabled' : ''}`} key={l.linkId}>
                <div className="lk-card-head">
                  <span className="lk-id">{l.linkId}</span>
                  <label>IP<input value={l.host} maxLength={64} onChange={e => patchLink(li, { host: e.target.value })} /></label>
                  <label>端口<input type="number" min={1} max={65535} value={l.port} onChange={e => patchLink(li, { port: Number(e.target.value) })} /></label>
                  <label>间隔ms<input type="number" min={200} max={600000} value={l.interval} onChange={e => patchLink(li, { interval: Number(e.target.value) })} /></label>
                  <label>超时ms<input type="number" min={2000} max={60000} value={l.timeout} onChange={e => patchLink(li, { timeout: Number(e.target.value) })} /></label>
                  <label className="chk" title="勾选后本链路不连真实设备：该链路每个从站都会作为「模拟点位」出现在大屏上，数值按剧本动态变化（正常→报警→回落），仅用于演示">
                    <input type="checkbox" checked={l.mock} onChange={e => patchLink(li, { mock: e.target.checked })} />模拟模式</label>
                  <label className="chk"><input type="checkbox" checked={l.enabled} onChange={e => patchLink(li, { enabled: e.target.checked })} />启用链路</label>
                  {!l.mock && (
                    <button className="btn" disabled={testingId === l.linkId} onClick={() => void testLink(l)}>
                      {testingId === l.linkId ? '探测中…' : '测试连接'}
                    </button>
                  )}
                  <button className="btn lk-head-add" title={`为 ${l.linkId} 添加从站通道`}
                    onClick={() => addSlave(li)}>＋ 添加从站</button>
                  <button className="btn danger" onClick={() => removeLink(li)}>删除链路</button>
                  <span className={`lk-state ${l.enabled ? 'on' : ''}`}>{l.enabled ? '已启用' : '已停用'}</span>
                  {liveLinkByAddr.get(`${l.host}:${l.port}`) && (() => {
                    const rt = liveLinkByAddr.get(`${l.host}:${l.port}`)!;
                    return <span className={`lk-live-badge ${rt.online > 0 ? 'ok' : 'bad'}`}>实时在线 {rt.online}/{rt.total}</span>;
                  })()}
                  {testResults[l.linkId] && (
                    <span className={testResults[l.linkId].reachable ? 'lk-test ok' : 'lk-test bad'}>
                      {testResults[l.linkId].reachable ? '✓' : '✕'} {testResults[l.linkId].message}
                    </span>
                  )}
                </div>

                <div className="lk-slaves">
                  {l.slaves.map((s, ci) => {
                    const parts = splitLabel(s.label, draft.areas);
                    // 上位机通过 sensorConfigRet.alarmLevels 逐传感器上报的三级阈值：只读回填，实际判级以它为准
                    const snapPoint = snapshot?.points.find(p => p.id === s.deviceId);
                    const reported = snapPoint?.levelsSource === 'device' ? snapPoint.levels : undefined;
                    return (
                      <div className="lk-slave" key={`${l.linkId}-${ci}`}>
                        <span className="lk-slave-tag">从站</span>
                        <input type="number" min={1} max={247} value={s.slave} title="Modbus 从站地址 1~247"
                          onChange={e => patchChannel(li, ci, { slave: Number(e.target.value) })} />
                        <select value={parts.area} title="点位所属厂区编码，来自「厂区管理」"
                          onChange={e => patchChannel(li, ci, { label: e.target.value + parts.device })}>
                          <option value="">（无厂区）</option>
                          {draft.areas.map(a => <option key={a.prefix} value={a.prefix}>{a.prefix.replace(/-+$/, '')}</option>)}
                        </select>
                        <span className="lk-dash" style={{ display: parts.area ? '' : 'none' }}>-</span>
                        <input className="lk-device" value={parts.device} maxLength={32 - parts.area.length}
                          placeholder="设备名，如 M03A" title="设备名，与厂区编码拼成完整点位名称（最长 32 字符）"
                          onChange={e => patchChannel(li, ci, { label: parts.area + e.target.value })} />
                        <input className="lk-device-id" value={s.deviceId} maxLength={32}
                          placeholder="如 ESD-01" title="通道 ID，全局唯一；勾了「模拟模式」时它会作为模拟点位的主键出现在大屏上"
                          onChange={e => patchChannel(li, ci, { deviceId: e.target.value })} />
                        {reported ? (
                          <span className="lk-levels reported"
                            title="该传感器三级报警阈值由上位机上报（alarmLevels），实际判级以此为准，此处只读回填；链路独立阈值与全局阈值不再对生效">
                            <em>设备上报</em>
                            <b className="lv1">{reported.level1}</b>
                            <b className="lv2">{reported.level2}</b>
                            <b className="lv3">{reported.level3}</b>
                          </span>
                        ) : <>
                          <label className="chk"><input type="checkbox" checked={s.levels !== null}
                            onChange={e => patchChannel(li, ci, { levels: e.target.checked ? { ...globalLevels } : null })} />独立阈值</label>
                          {s.levels && (
                            <span className="lk-levels">
                              <input type="number" className="lv1" min={1} max={3000} value={s.levels.level1}
                                onChange={e => patchChannel(li, ci, { levels: { ...s.levels!, level1: Number(e.target.value) } })} />
                              <input type="number" className="lv2" min={1} max={3000} value={s.levels.level2}
                                onChange={e => patchChannel(li, ci, { levels: { ...s.levels!, level2: Number(e.target.value) } })} />
                              <input type="number" className="lv3" min={1} max={3000} value={s.levels.level3}
                                onChange={e => patchChannel(li, ci, { levels: { ...s.levels!, level3: Number(e.target.value) } })} />
                            </span>
                          )}
                        </>}
                        <button className="btn danger" title="删除此从站通道" onClick={() => removeChannel(li, ci)}>删除</button>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

        <div className="modal-actions">
          <span className="form-error">{error}</span>
          {!authed && <button className="btn" onClick={() => onNeedLogin('编辑链路配置需要管理员登录')}>仅管理员可编辑</button>}
          <button className="btn" disabled={!dirty}
            title={dirty ? '放弃本次未保存的修改，回到上次保存的内容' : '当前没有未保存的修改'}
            onClick={() => { setDraft(structuredClone(original)); setTestResults({}); setError(null); }}>撤销修改</button>
          <button className="btn" onClick={onClose}>关闭</button>
          <button className="btn primary" disabled={saving || !authed} onClick={() => void save()}>{saving ? '保存中…' : '💾 保存设置'}</button>
        </div>
      </div>
    </div>
  );
}
