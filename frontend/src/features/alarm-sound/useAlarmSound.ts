import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client.js';
import { alarmSound, type SoundLevel } from './alarmSound.js';
import type { BuzzerConfig, ScreenSnapshot } from '../../types/domain.js';

const MUTE_KEY = 'esd-alarm-sound-muted';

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
 * 报警声：等级出现即按该等级音色/节奏持续提示，等级消失自动停；
 * 尊重配置里的「声音提醒」总开关与分级勾选，也能被顶栏按钮临时静音（记在 localStorage）。
 */
export function useAlarmSound(snapshot: ScreenSnapshot | null, lastAlarm: string | null) {
  const [muted, setMuted] = useState(() => {
    try { return window.localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; }
  });
  const [buzzer, setBuzzer] = useState<BuzzerConfig | null>(null);
  const [ready, setReady] = useState(alarmSound.ready);

  // 声音提醒配置：进页面拉一次，之后每分钟刷一次，配置保存后立即刷
  useEffect(() => {
    let alive = true;
    const load = () => {
      api.getConfig()
        .then(c => { if (alive) setBuzzer(c.buzzer); })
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

  const level = activeAlarmLevel(snapshot, buzzer);
  const enabled = (buzzer ? buzzer.enabled : true) && !muted;

  // 等级持续期间按该等级节奏重复；等级变化立即换音，等级消失/静音即停
  useEffect(() => {
    if (!level || !enabled || !ready) return;
    alarmSound.play(level);
    const t = window.setInterval(() => alarmSound.play(level), alarmSound.repeatMs(level));
    return () => window.clearInterval(t);
  }, [level, enabled, ready]);

  // 新告警到达（同一等级也补一响），避免要等下一个节拍才知道又有新点位报警
  const lastAlarmRef = useRef<string | null>(null);
  useEffect(() => {
    if (!lastAlarm) return;
    if (lastAlarmRef.current === lastAlarm) return;
    lastAlarmRef.current = lastAlarm;
    if (!enabled || !ready) return;
    const hit = /(\d)\s*级/.exec(lastAlarm);
    const lv = hit ? Number(hit[1]) : 0;
    if (lv !== 1 && lv !== 2 && lv !== 3) return;
    if (buzzer && ((lv === 1 && !buzzer.lv1) || (lv === 2 && !buzzer.lv2) || (lv === 3 && !buzzer.lv3))) return;
    alarmSound.play(lv);
  }, [lastAlarm, enabled, ready, buzzer]);

  const toggle = () => {
    setMuted(m => {
      const next = !m;
      try { window.localStorage.setItem(MUTE_KEY, next ? '1' : '0'); } catch { /* 隐私模式忽略 */ }
      return next;
    });
    if (muted) void alarmSound.unlock().then(ok => { if (ok) setReady(true); });
  };

  return { muted, ready, toggle, level };
}
