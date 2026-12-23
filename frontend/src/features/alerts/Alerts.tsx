import { useEffect, useRef, useState } from 'react';
import type { ConnState } from '../../api/stream.js';
import type { ScreenSnapshot } from '../../types/domain.js';
import { LOCKED_TEXT } from '../../core/uiFlags.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  notice: string | null;
  conn: ConnState;
  lastAlarm: string | null;
  /** 未登录（无任何用户会话）：只播报「系统未启用」，不再提示登录，也不播点位告警 */
  locked?: boolean;
  onDismiss: () => void;
}

/** 一条告警播报的存活时间：过了就不再占据播报条（卡片红环/等级徽标仍然常亮） */
const ALARM_TTL_MS = 12000;
/** 操作类提示（登录、保存成功/失败）自动收起，避免长期压住实时告警 */
const NOTICE_TTL_MS = 10000;
const MAX_ITEMS = 6;

interface AlarmItem {
  key: number;
  text: string;
  level: number;
  at: number;
}

/**
 * 告警播报条：固定在顶栏下方的独立一条，**占位不遮挡卡片**。
 * 原来是 fixed 浮层，会压住右上角点位的「当前静电压/告警级别」——大屏最要紧的读数被盖住。
 * 优先级：离线 > 操作提示 > 最新告警 > 正常态。
 */
export function Alerts({ snapshot, notice, conn, lastAlarm, locked = false, onDismiss }: Props) {
  const [items, setItems] = useState<AlarmItem[]>([]);
  const [noticeAt, setNoticeAt] = useState(0);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  // 快照每 0.5s 换一次；用 ref 取当前点位表，避免它把「新增一条播报」的副作用反复触发
  const snapRef = useRef<ScreenSnapshot | null>(snapshot);
  snapRef.current = snapshot;

  // 1s 心跳：驱动过期清理与提示自动收起
  useEffect(() => {
    const t = window.setInterval(() => setTick(v => v + 1), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!lastAlarm) return;
    const level = Number(/(\d)\s*级/.exec(lastAlarm)?.[1] ?? 0);
    // 原始报文是「machine-001:ESD-NEW-1 触发 2 级预警 · -516.0V」，播报条改说人话：厂区 · 点位名
    const [rawId = '', tail = ''] = lastAlarm.split(' 触发 ');
    const hit = snapRef.current?.points.find(p => p.id === rawId);
    const who = hit ? `${hit.area} · ${hit.name}` : rawId;
    const text = tail ? `${who} 触发 ${tail}` : lastAlarm;
    seq.current += 1;
    setItems(prev => [{ key: seq.current, text, level, at: Date.now() }, ...prev].slice(0, MAX_ITEMS));
  }, [lastAlarm]);

  useEffect(() => {
    if (!notice) return;
    setNoticeAt(Date.now());
  }, [notice]);

  // 到点的播报退出队列（同一秒内没有过期项就原样返回，不触发重渲染）
  useEffect(() => {
    const now = Date.now();
    setItems(prev => {
      const next = prev.filter(i => now - i.at < ALARM_TTL_MS);
      return next.length === prev.length ? prev : next;
    });
  }, [tick]);

  // 操作提示（含「登录已过期，请重新登录」这类会话提示）照常展示，锁屏时也保留：只压 10s，之后回落到锁屏文案
  const noticeAlive = Boolean(notice) && Date.now() - noticeAt < NOTICE_TTL_MS;
  const latest = items[0];

  let lv: number | 'off' | 'lock' | 'none' = 'none';
  let text = '实时监控中 · 暂无告警';
  let more = 0;

  if (locked) {
    // 未登录：不播告警、不主动提示「请登录」，只说明系统未启用（灰蓝中性色，不当成故障）；
    // 但如果刚发生过需要提示的事（如登录已过期），先把那句话说完
    lv = 'lock';
    text = noticeAlive && notice ? notice : LOCKED_TEXT;
  } else if (conn === 'offline') {
    lv = 'off';
    text = '离线：正在重新连接实时数据通道';
  } else if (noticeAlive && notice) {
    text = notice;
  } else if (latest) {
    lv = latest.level;
    text = latest.text;
    more = items.length - 1;
  }

  return (
    <div className={`alarm-bar ab-${lv}`} role="status" aria-live="polite">
      <span className="ab-dot" />
      <span className="ab-text" title={text}>{text}</span>
      {more > 0 && <span className="ab-more">另有 {more} 条</span>}
      {lv === 'none' && noticeAlive && (
        <button className="ab-close" onClick={onDismiss} aria-label="关闭提示">✕</button>
      )}
    </div>
  );
}
