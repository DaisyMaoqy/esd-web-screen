import type { ScreenSnapshot } from '../../types/domain.js';

interface Props { snapshot: ScreenSnapshot | null }

export function Legend({ snapshot }: Props) {
  const lv = snapshot?.legend ?? { level1: 500, level2: 1000, level3: 1500 };
  return (
    <div className="legend">
      <span className="live">{snapshot?.broadcastText ?? '实时播报：等待数据…'}</span>
      <span className="sep" />
      <span>等级色：</span>
      <span className="levels">
        <span><i className="lv-blue" />≤ ±{lv.level1} 蓝色</span>
        <span><i className="lv-yellow" />±{lv.level1}~±{lv.level2} 黄色</span>
        <span><i className="lv-orange" />±{lv.level2}~±{lv.level3} 橙色</span>
        <span><i className="lv-red" />≥ ±{lv.level3} 红色</span>
      </span>
      <span className="right">
        监测模式：电场值 / 告警级别 / 风机状态 · {snapshot?.points.length ?? 0} 组传感器与风机在线
      </span>
    </div>
  );
}
