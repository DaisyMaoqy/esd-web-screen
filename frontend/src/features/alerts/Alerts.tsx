import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConnState } from '../../api/stream.js';
import type { AlarmLevel, ScreenSnapshot } from '../../types/domain.js';
import { LOCKED_TEXT } from '../../core/uiFlags.js';
import { cardVoltageText } from '../../core/format.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  notice: string | null;
  conn: ConnState;
  /** 未登录（无任何用户会话）：只播报「系统未启用」，不再提示登录，也不播点位告警 */
  locked?: boolean;
  onDismiss: () => void;
  /** 点击当前告警条：定位到对应点位卡片 */
  onLocate: (pointId: string) => void;
}

/** 每条告警在播报条上停留时长（ms）：多条时逐条轮播切换 */
const ROTATE_MS = 3500;
/** 轮播队列最多展示条数；超出部分在「告警记录」弹窗里看全量 */
const MAX_ITEMS = 8;
/** 操作类提示（登录、保存成功/失败）自动收起，避免长期压住实时告警 */
const NOTICE_TTL_MS = 10000;

interface AlarmItem {
  id: string;
  level: AlarmLevel;
  text: string;
  /** 点位名 + 设备号（同名点位可区分），与卡片头部「设备」列口径一致 */
  tag: string;
  at: number;
}

/**
 * 告警播报条：固定在顶栏下方的独立一条，占位不遮挡卡片。
 * 多条告警时按「三级 → 二级 → 一级」逐条轮播，每条停留 ROTATE_MS，
 * 右侧 x/y 指示当前进度；鼠标悬停暂停，方便现场读某一条。
 * 优先级：离线 > 操作提示 > 当前告警 > 正常态。
 */
export function Alerts({ snapshot, notice, conn, locked = false, onDismiss, onLocate }: Props) {
  const [noticeAt, setNoticeAt] = useState(0);
  const [index, setIndex] = useState(0);
  const hoverRef = useRef(false);

  useEffect(() => {
    if (!notice) return;
    setNoticeAt(Date.now());
  }, [notice]);

  /**
   * 当前仍在告警中的点位：直接取实时快照（在线且 level>0），
   * 与下方卡片红环 / 等级徽标口径一致。
   * 不再用 SSE 事件 + TTL 的临时队列：事件过期后告警其实还在响，
   * 旧队列会出现「卡片红着、播报条却安静」的空档。
   * 排序：等级高的优先，同等级按最后上报时间新的优先。
   */
  const alarms = useMemo<AlarmItem[]>(() => (snapshot?.points ?? [])
    .filter(p => p.online && p.level > 0)
    .map(p => {
      // 点位名在多点位同名时无法区分，补上设备号 code，与卡片头部「设备」列口径一致，便于定位核对
      const tag = p.code && p.code !== p.name ? `${p.name || p.code}（${p.code}）` : (p.name || p.code);
      return {
        id: p.id,
        level: p.level,
        at: Date.parse(p.updatedAt) || 0,
        tag,
        text: `${p.area || '其他'} · ${tag} 触发 ${p.level} 级预警 · ${cardVoltageText(p.fieldV)}V`,
      };
    })
    .sort((a, b) => b.level - a.level || b.at - a.at)
    .slice(0, MAX_ITEMS), [snapshot]);

  // 队列成员变化（有告警进入/退出）回到第一条；列表变短时把越界下标收拢
  const idsKey = alarms.map(a => a.id).join('|');
  const prevKeyRef = useRef(idsKey);
  useEffect(() => {
    if (prevKeyRef.current !== idsKey) {
      prevKeyRef.current = idsKey;
      setIndex(0);
    } else {
      setIndex(i => Math.min(i, Math.max(0, alarms.length - 1)));
    }
  }, [idsKey, alarms.length]);

  // 多条时逐条轮播；悬停暂停，避免读到一半被切走
  useEffect(() => {
    if (alarms.length <= 1) return;
    const t = window.setInterval(() => {
      if (!hoverRef.current) setIndex(i => (i + 1) % alarms.length);
    }, ROTATE_MS);
    return () => window.clearInterval(t);
  }, [alarms.length]);

  const noticeAlive = Boolean(notice) && Date.now() - noticeAt < NOTICE_TTL_MS;
  const curIndex = Math.min(index, Math.max(0, alarms.length - 1));
  const current = alarms[curIndex];
  /** 仅当前真实告警可点击定位到对应卡片；离线/操作提示/正常态不触发 */
  const clickable = !locked && current && conn !== 'offline' && !noticeAlive;

  let lv: AlarmLevel | 'off' | 'lock' | 'none' = 'none';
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
  } else if (current) {
    lv = current.level;
    text = current.text;
    more = alarms.length;
  }

  return (
    <div
      className={`alarm-bar ab-${lv}${clickable ? ' clickable' : ''}`}
      role="status"
      aria-live="polite"
      data-alarm-id={current ? current.id : undefined}
      onClick={clickable && current ? () => onLocate(current.id) : undefined}
      onMouseEnter={() => { hoverRef.current = true; }}
      onMouseLeave={() => { hoverRef.current = false; }}
    >
      <span className="ab-dot" />
      <span className="ab-text" key={current ? current.id : text} title={clickable ? `点击定位到 ${current.text}` : text}>{text}</span>
      {more > 1 && (
        <span className="ab-more" title={`当前共 ${more} 条告警，正在逐条轮播`}>{curIndex + 1}/{more}</span>
      )}
      {lv === 'none' && noticeAlive && (
        <button className="ab-close" onClick={onDismiss} aria-label="关闭提示">✕</button>
      )}
    </div>
  );
}
