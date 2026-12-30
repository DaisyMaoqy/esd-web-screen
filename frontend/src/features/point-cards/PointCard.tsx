import { FAN_STATE_CLASS, FAN_VALUE_CLASS, LEVEL_CLASS, cardVoltageText, sinceText } from '../../core/format.js';
import type { PointSnapshot } from '../../types/domain.js';
import { FanControl } from '../fan-control/FanControl.js';
import { FanIcon } from '../fan-control/FanIcon.js';

interface Props {
  point: PointSnapshot;
  index: number;
  authed: boolean;
  onNeedLogin: (hint?: string) => void;
  onNotify: (msg: string | null) => void;
  /** 点击告警条定位：本轮高亮该卡片 */
  focused?: boolean;
  /** 点击卡片查看点位详情（实时监测 / 历史回放），风机按钮区域不触发 */
  onOpenDetail: (id: string) => void;
}

const sensorSVG = (
  <svg className="sensor-svg" viewBox="0 0 64 64">
    <rect x="20" y="20" width="24" height="24" rx="4" />
    <path d="M26 20v-7M32 20v-7M38 20v-7M26 44v7M32 44v7M38 44v7M20 26h-7M20 32h-7M20 38h-7M44 26h7M44 32h7M44 38h7" />
    <circle cx="32" cy="32" r="4" fill="#f2fbff" stroke="none" />
    <path d="M24 32a8 8 0 0 1 8-8M40 32a8 8 0 0 1-8 8" />
  </svg>
);

const baseHTML = <div className="base"><div className="ring2" /><div className="ring1" /><div className="plate" /><div className="cap" /></div>;

/**
 * 卡片「风机控制」条是否显示（见 docs/风机DO写命令协议-v1.md）。
 * 上位机侧还没实现 analogIoWrite 的接收端，点按钮只会超时报错，
 * 现场先整体隐藏——**任何登录状态下都不显示**；等网关支持后把这里改成 true 即恢复，
 * 恢复后仍是「仅管理员可点、其他人只读提示」。
 */
const SHOW_FAN_CONTROL = false;

/** 单组「传感器 + 风机」卡片：风机工况用矢量 SVG 动态体现 */
export function PointCard({ point, index, authed, onNeedLogin, onNotify, focused, onOpenDetail }: Props) {
  const id = String(index + 1).padStart(2, '0');
  // 卡片头部把身份写清楚：序号 / 厂区 / 点位名称 / 设备编号（多台采集程序时再补机器号，见 title）
  // 注意：`area` 是厂区（lineId，如 L1），不是串口链路（链路是 IP:端口，见链路配置与详情弹窗）
  const machine = point.machineId ?? (point.id.includes(':') ? point.id.split(':')[0] : '');
  // 离线点位保留最后一次数值，但不能让旧值继续冒充「当前值」：读数、级别、风机构况一律改成离线态
  const offline = !point.online;
  return (
    <div className={`card ${point.level === 3 ? 'alert-3' : point.level === 2 ? 'alert-2' : ''} ${offline ? 'is-offline' : ''} ${focused ? 'is-focus' : ''}`}
      data-card={point.id}
      title={`厂区 ${point.area} · 点位 ${point.name || '--'} · 设备 ${point.code}${machine ? ` · 机器 ${machine}` : ''}${offline ? ` · 已离线（最后上报 ${sinceText(point.updatedAt)}）` : ''}｜点击查看详情`}
      role="button" tabIndex={0}
      onClick={() => onOpenDetail(point.id)}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenDetail(point.id); } }}>
      <div className="card-tag">
        <b>{id}</b>
        <span className="tag-field"><i>厂区</i><em>{point.area || '--'}</em></span>
        <span className="tag-field"><i>点位</i><em>{point.name || '--'}</em></span>
        <span className="tag-field tag-code"><i>设备</i><em>{point.code || '--'}</em></span>
        {point.simulated && <span className="tag-sim" title="当前显示的是「模拟模式」配置的演示值，不是真实采集">模拟</span>}
        {offline && <span className="tag-off" title={`最后上报 ${sinceText(point.updatedAt)}`}>离线</span>}
      </div>
      <div className="icon-col">
        <div className="orbit-row">
          <div className={`orbit sensor ${LEVEL_CLASS[point.level]}`}><span className="spark s1" /><span className="spark s2" />{sensorSVG}</div>
          <div className={`orbit fan ${FAN_STATE_CLASS[point.fanStatus]}`}>
            <FanIcon status={point.fanStatus} label={point.fanLabel} />
          </div>
        </div>
        {baseHTML}
      </div>
      <div className="info-col">
        <div className="bar"><div className="bar-in"><span className="bar-label">当前静电压：</span>{offline
          ? <span className="bar-value lv-off">--</span>
          : <span className={`bar-value ${LEVEL_CLASS[point.level]}`}>{cardVoltageText(point.fieldV)}<small>V</small></span>}</div></div>
        <div className="bar"><div className="bar-in"><span className="bar-label">当前告警级别：</span><span className={`bar-value ${offline ? 'lv-off' : LEVEL_CLASS[point.level]}`}>{offline ? '离线' : point.levelLabel}</span></div></div>
        <div className="bar"><div className="bar-in"><span className="bar-label">当前风机状态：</span><span className={`bar-value ${offline ? 'lv-off' : FAN_VALUE_CLASS[point.fanStatus]}`}>{offline ? '—' : point.fanLabel}</span></div></div>
        {SHOW_FAN_CONTROL && (
          <FanControl point={point} authed={authed} onNeedLogin={onNeedLogin} onNotify={onNotify} />
        )}
      </div>
    </div>
  );
}
