import type { ScreenSnapshot } from '../../types/domain.js';

interface Props { snapshot: ScreenSnapshot | null }

export function Legend({ snapshot }: Props) {
  return (
    <div className="legend">
      <span className="right">
        监测模式：电场值 / 风机状态 · {snapshot?.points.length ?? 0} 组传感器与风机在线
      </span>
    </div>
  );
}
