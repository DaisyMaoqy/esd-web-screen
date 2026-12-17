import { API_BASE, EP } from './endpoints.js';
import type { ScreenSnapshot } from '../types/domain.js';

export type ConnState = 'connecting' | 'online' | 'offline';

export interface StreamHandlers {
  onSnapshot: (s: ScreenSnapshot) => void;
  onStatus?: (state: ConnState) => void;
  onUpstreamError?: (message: string) => void;
  onAlarm?: (payload: { pointId: string; level: number; valueV: number }) => void;
}

/** SSE 订阅：首帧补快照、心跳保活、断线自动重连（含心跳超时兜底） */
export function connectStream(h: StreamHandlers): () => void {
  let es: EventSource | null = null;
  let reconnectTimer: number | undefined;
  let heartbeatTimer: number | undefined;
  let closed = false;

  const mark = (s: ConnState) => h.onStatus?.(s);
  const resetHeartbeat = () => {
    if (heartbeatTimer) window.clearTimeout(heartbeatTimer);
    // 轮询周期 6s + 网络抖动，45s 未收到任何事件视为断线
    heartbeatTimer = window.setTimeout(() => {
      es?.close(); es = null; mark('offline'); scheduleReconnect();
    }, 45_000);
  };
  const scheduleReconnect = () => {
    if (closed || reconnectTimer) return;
    reconnectTimer = window.setTimeout(() => { reconnectTimer = undefined; open(); }, 3000);
  };
  const open = () => {
    if (closed) return;
    es?.close();
    mark('connecting');
    es = new EventSource(API_BASE + EP.stream);
    es.addEventListener('connected', () => { mark('online'); resetHeartbeat(); });
    es.addEventListener('snapshot', (e) => {
      try { h.onSnapshot(JSON.parse((e as MessageEvent).data) as ScreenSnapshot); } catch { /* 忽略坏帧 */ }
      mark('online'); resetHeartbeat();
    });
    es.addEventListener('fan', () => { mark('online'); resetHeartbeat(); });
    es.addEventListener('alarm', (e) => {
      try { h.onAlarm?.(JSON.parse((e as MessageEvent).data)); } catch { /* ignore */ }
      resetHeartbeat();
    });
    es.addEventListener('upstream_error', (e) => {
      try { h.onUpstreamError?.(JSON.parse((e as MessageEvent).data).message); } catch { /* ignore */ }
      resetHeartbeat();
    });
    es.onerror = () => { mark('offline'); scheduleReconnect(); };
    resetHeartbeat();
  };
  open();
  return () => {
    closed = true;
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    if (heartbeatTimer) window.clearTimeout(heartbeatTimer);
    es?.close();
  };
}
