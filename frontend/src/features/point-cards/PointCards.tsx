import type { ScreenSnapshot } from '../../types/domain.js';
import { PointCard } from './PointCard.js';

interface Props {
  snapshot: ScreenSnapshot | null;
  authed: boolean;
  onNeedLogin: () => void;
  onNotify: (msg: string | null) => void;
  onOpenDetail: (id: string) => void;
}

export function PointCards({ snapshot, authed, onNeedLogin, onNotify, onOpenDetail }: Props) {
  return (
    <div className="cards" id="cards">
      {(snapshot?.points ?? []).map((p, i) => (
        <PointCard key={p.id} point={p} index={i} authed={authed} onNeedLogin={onNeedLogin}
          onNotify={onNotify} onOpenDetail={onOpenDetail} />
      ))}
    </div>
  );
}
