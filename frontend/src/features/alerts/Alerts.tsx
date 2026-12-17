import type { ConnState } from '../../api/stream.js';

interface Props {
  notice: string | null;
  conn: ConnState;
  lastAlarm: string | null;
  onDismiss: () => void;
}

export function Alerts({ notice, conn, lastAlarm, onDismiss }: Props) {
  const text = conn === 'offline' ? '离线：正在重新连接实时数据通道' : notice ?? lastAlarm;
  if (!text) return null;
  return (
    <div className="alert-toast" role="status">
      <span>{text}</span>
      <button onClick={onDismiss} aria-label="关闭提示">✕</button>
    </div>
  );
}
