import type { ScreenSnapshot } from '../../types/domain.js';
import { LOCKED_TEXT } from '../../core/uiFlags.js';
import { PointCard } from './PointCard.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  authed: boolean;
  /** 未登录：不展示任何点位，只给「系统未启用」占位 */
  locked?: boolean;
  onNeedLogin: (hint?: string) => void;
  onNotify: (msg: string | null) => void;
  onOpenDetail: (id: string) => void;
  /** 告警条点击定位：需要高亮的点位卡片 */
  focusPointId: string | null;
}

export function PointCards({ snapshot, authed, locked = false, onNeedLogin, onNotify, onOpenDetail, focusPointId }: Props) {
  const known = locked ? [] : snapshot?.points ?? [];
  /**
   * 卡片区只放在线点位：离线点位的读数全是 --，摆一排「--」只会占版面、还会被当成实时值。
   * 离线点位转到右下「点位离线消息」表（谁离线、离线多久、最后上报时刻都在那儿）。
   */
  const points = known.filter(p => p.online);
  // 点位少（≤3 个，只占一行）时不再让卡片撑满整屏高，改用「最高约 1.25 倍最小高度」的适宜高度
  return (
    <div className={`cards ${points.length > 0 && points.length <= 3 ? 'cards-sparse' : ''}`} id="cards">
      {locked && <div className="lock-hint">{LOCKED_TEXT}</div>}
      {!locked && points.length === 0 && (
        <div className="lock-hint">{known.length > 0 ? '当前没有在线点位，离线点位见右下「点位离线消息」' : '暂无点位数据'}</div>
      )}
      {points.map((p, i) => (
        <PointCard key={p.id} point={p} index={i} authed={authed} onNeedLogin={onNeedLogin}
          onNotify={onNotify} onOpenDetail={onOpenDetail} focused={p.id === focusPointId} />
      ))}
    </div>
  );
}
