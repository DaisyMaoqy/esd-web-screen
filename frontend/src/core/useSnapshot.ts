import { useCallback, useEffect, useRef, useState } from 'react';
import { api, friendlyError } from '../api/client.js';
import { connectStream, type ConnState } from '../api/stream.js';
import type { ScreenSnapshot } from '../types/domain.js';

/**
 * 首屏 REST 拉一次 + SSE 持续推送，断线显示离线提示。
 *
 * 渲染合并：后端按采集速度自适应下发 `overview.pushIntervalMs`，前端按同一节奏合并
 * setSnapshot —— 不写死 500ms，避免「后端降频了前端还在空转」或「后端提速了前端还卡着」。
 * 合并策略是「保留最新帧」而不是排队，所以不会因为快照堆积导致画面越跑越慢。
 */
export function useScreenData() {
  const [snapshot, setSnapshot] = useState<ScreenSnapshot | null>(null);
  const [conn, setConn] = useState<ConnState>('connecting');
  const [notice, setNotice] = useState<string | null>(null);
  const [lastAlarm, setLastAlarm] = useState<string | null>(null);

  const pushNotice = useCallback((msg: string | null) => setNotice(msg), []);

  useEffect(() => {
    let pending: ScreenSnapshot | null = null;
    let timer: number | undefined;
    let pushMs = 1000; // 未拿到后端节奏前的保守值

    const flush = () => {
      timer = undefined;
      if (!pending) return;
      const next = pending;
      pending = null;
      setSnapshot(next);
      const adv = next.overview?.pushIntervalMs;
      if (adv && adv > 0) pushMs = adv;
    };
    const accept = (s: ScreenSnapshot) => {
      const adv = s.overview?.pushIntervalMs;
      if (adv && adv > 0) pushMs = adv;
      pending = s;
      if (timer === undefined) timer = window.setTimeout(flush, Math.max(50, pushMs));
    };

    api.getSnapshot().then(s => { pending = s; flush(); }).catch(e => setNotice(friendlyError(e)));
    const stop = connectStream({
      onSnapshot: accept,
      onStatus: setConn,
      onUpstreamError: (m) => setNotice(m),
      onAlarm: (a) => setLastAlarm(`${a.pointId} 触发 ${a.level} 级预警 · ${a.valueV.toFixed(1)}V`),
    });
    return () => {
      stop();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  return { snapshot, conn, notice, pushNotice, lastAlarm };
}
