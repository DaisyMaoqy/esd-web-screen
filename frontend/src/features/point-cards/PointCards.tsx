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
}

export function PointCards({ snapshot, authed, locked = false, onNeedLogin, onNotify, onOpenDetail }: Props) {
  const points = locked ? [] : snapshot?.points ?? [];
  // 点位少（≤3 个，只占一行）时不再让卡片撑满整屏高，改用「最高约 1.25 倍最小高度」的适宜高度
  return (
    <div className={`cards ${points.length > 0 && points.length <= 3 ? 'cards-sparse' : ''}`} id="cards">
      {locked && <div className="lock-hint">{LOCKED_TEXT}</div>}
      {points.map((p, i) => (
        <PointCard key={p.id} point={p} index={i} authed={authed} onNeedLogin={onNeedLogin}
          onNotify={onNotify} onOpenDetail={onOpenDetail} />
      ))}
    </div>
  );
}
