import { useCallback, useEffect, useState } from 'react';
import { api, friendlyError } from '../api/client.js';
import { connectStream, type ConnState } from '../api/stream.js';
import type { ScreenSnapshot } from '../types/domain.js';

/** 首屏 REST 拉一次 + SSE 持续推送，断线显示离线提示 */
export function useScreenData() {
  const [snapshot, setSnapshot] = useState<ScreenSnapshot | null>(null);
  const [conn, setConn] = useState<ConnState>('connecting');
  const [notice, setNotice] = useState<string | null>(null);
  const [lastAlarm, setLastAlarm] = useState<string | null>(null);

  const pushNotice = useCallback((msg: string | null) => setNotice(msg), []);

  useEffect(() => {
    api.getSnapshot().then(setSnapshot).catch(e => setNotice(friendlyError(e)));
    return connectStream({
      onSnapshot: setSnapshot,
      onStatus: setConn,
      onUpstreamError: (m) => setNotice(m),
      onAlarm: (a) => setLastAlarm(`${a.pointId} 触发 ${a.level} 级预警 · ${a.valueV.toFixed(1)}V`),
    });
  }, []);

  return { snapshot, conn, notice, pushNotice, lastAlarm };
}
