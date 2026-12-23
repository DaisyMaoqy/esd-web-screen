import { useEffect, useRef, useState } from 'react';
import { api, friendlyError } from '../../api/client.js';
import { alarmSound, type SoundLevel } from './alarmSound.js';
import type { BuzzerConfig, GlobalConfig, ScreenSnapshot } from '../../types/domain.js';

const MUTE_KEY = 'esd-alarm-sound-muted';

/** 写本机静音标记；隐私模式等存不进去就只影响当前页面 */
function persistMuted(v: boolean): void {
  try { window.localStorage.setItem(MUTE_KEY, v ? '1' : '0'); } catch { /* 忽略 */ }
}

/** 大屏上当前生效的报警等级：取存在的最高等级，且该等级在「声音提醒」里勾选了 */
export function activeAlarmLevel(
  snapshot: ScreenSnapshot | null,
  buzzer: BuzzerConfig | null,
): 0 | SoundLevel {
  const o = snapshot?.overview;
  if (!o) return 0;
  const cand: Array<[SoundLevel, number, boolean]> = [
    [3, o.level3, buzzer ? buzzer.lv3 : true],
    [2, o.level2, buzzer ? buzzer.lv2 : true],
    [1, o.level1, buzzer ? buzzer.lv1 : true],
  ];
  for (const [lv, count, on] of cand) if (count > 0 && on) return lv;
  return 0;
}

/**
 * 报警声：等级出现即按该等级音色/节奏持续提示，等级消失自动停。
 *
 * 状态只有两个来源，顶栏按钮与配置页共用同一份：
 * - **服务端「声音提醒 → 总开关」**（`buzzer.enabled`）：管理员点顶栏按钮就是改它，
 *   等同于去配置页勾选并保存，所有大屏一致；
 * - **本机静音**（localStorage）：普通用户没有写权限，点顶栏按钮只在当前这台机器静音。
 *
 * 注意两种身份不能叠加：管理员身份下按钮只代表服务端总开关，本机静音标记（例如登录前
 * 点过「静音」留下的）一律清掉、不参与判断——否则服务端开着、本机却一直显示「静音」，
 * 怎么点都开不回来。
 */
export function useAlarmSound(
  snapshot: ScreenSnapshot | null,
  lastAlarm: string | null,
  canEdit: boolean,
  onNotify?: (msg: string | null) => void,
) {
  const [muted, setMuted] = useState(() => {
    try { return window.localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; }
  });
  const [cfg, setCfg] = useState<GlobalConfig | null>(null);
  const [ready, setReady] = useState(alarmSound.ready);
  const [pending, setPending] = useState(false);

  // 声音提醒配置：进页面拉一次，之后每分钟刷一次，配置保存后立即刷
  useEffect(() => {
    let alive = true;
    const load = () => {
      api.getConfig()
        .then(c => { if (alive) setCfg(c); })
        .catch(() => undefined);
    };
    void load();
    const timer = window.setInterval(load, 60000);
    const onSaved = () => load();
    window.addEventListener('esd:config-saved', onSaved);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener('esd:config-saved', onSaved);
    };
  }, []);

  // 浏览器要求先有用户交互才允许出声：首次点击/按键解锁一次即可
  useEffect(() => {
    if (ready) return;
    const unlock = () => {
      void alarmSound.unlock().then(ok => {
        if (!ok) return;
        setReady(true);
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
      });
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [ready]);

  const buzzer = cfg?.buzzer ?? null;
  const serverOn = buzzer ? buzzer.enabled : true;

  // 管理员身份下本机静音标记不参与判断，顺手清掉（登录前/历史遗留的），避免「服务端开着却一直静音」
  useEffect(() => {
    if (!canEdit || !muted) return;
    setMuted(false);
    persistMuted(false);
  }, [canEdit, muted]);

  /** 这台机器最终会不会响：管理员只看服务端总开关；其他人还要本机没静音 */
  const soundOn = serverOn && (canEdit || !muted);
  const level = activeAlarmLevel(snapshot, buzzer);
  const canSound = soundOn && !pending;

  // 等级持续期间按该等级节奏重复；等级变化立即换音，等级消失/静音即停
  useEffect(() => {
    if (!level || !canSound || !ready) return;
    alarmSound.play(level);
    const t = window.setInterval(() => alarmSound.play(level), alarmSound.repeatMs(level));
    return () => window.clearInterval(t);
  }, [level, canSound, ready]);

  // 新告警到达（同一等级也补一响），避免要等下一个节拍才知道又有新点位报警
  const lastAlarmRef = useRef<string | null>(null);
  useEffect(() => {
    if (!lastAlarm) return;
    if (lastAlarmRef.current === lastAlarm) return;
    lastAlarmRef.current = lastAlarm;
    if (!canSound || !ready) return;
    const hit = /(\d)\s*级/.exec(lastAlarm);
    const lv = hit ? Number(hit[1]) : 0;
    if (lv !== 1 && lv !== 2 && lv !== 3) return;
    if (buzzer && ((lv === 1 && !buzzer.lv1) || (lv === 2 && !buzzer.lv2) || (lv === 3 && !buzzer.lv3))) return;
    alarmSound.play(lv);
  }, [lastAlarm, canSound, ready, buzzer]);

  /**
   * 顶栏按钮：管理员改服务端总开关（与配置页同步），其他人只在本机静音。
   * 无论哪种，都顺手解锁浏览器音频。
   */
  const toggle = async () => {
    void alarmSound.unlock().then(ok => { if (ok) setReady(true); });
    if (canEdit && cfg) {
      // 以「这台机器当前是否真的会响」为基准取反：本机静音标签残留时点一下是开启，而不是把全局总开关关掉
      const wantOn = !soundOn;
      if (muted) { setMuted(false); persistMuted(false); }
      const prev = cfg;
      const next: GlobalConfig = { ...cfg, buzzer: { ...cfg.buzzer, enabled: wantOn } };
      setCfg(next);            // 先本地生效，点击立刻有反馈
      setPending(true);
      try {
        await api.saveConfig(next);
        window.dispatchEvent(new Event('esd:config-saved'));
      } catch (e) {
        setCfg(prev);          // 写失败回滚，避免按钮状态和配置页对不上，并明确告知原因
        onNotify?.(`报警声开关保存失败：${friendlyError(e)}`);
      } finally {
        setPending(false);
      }
      return;
    }
    if (!canEdit && !serverOn) {
      // 管理员关了总开关：普通用户本机开不了，点按钮给出说明而不是静默无反应
      onNotify?.('管理员已关闭「配置 → 声音提醒」总开关，需管理员开启后才会响');
      return;
    }
    setMuted(m => {
      const next = !m;
      persistMuted(next);
      return next;
    });
  };

  return { soundOn, serverOn, muted, ready, pending, canEdit, toggle, level };
}
