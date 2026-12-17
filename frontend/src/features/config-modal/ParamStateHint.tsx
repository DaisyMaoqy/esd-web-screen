import { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import type { ParamState } from '../../types/domain.js';

/** 配置弹窗顶部提示：明确阈值/参数的权威源在第三方接口，便于现场排障 */
export function ParamStateHint() {
  const [s, setS] = useState<ParamState | null>(null);
  useEffect(() => { api.getParamState().then(setS).catch(() => {}); }, []);
  if (!s) return null;
  return (
    <div className="us-hint">
      参数来源：第三方接口（{s.upstreamName}）· v{s.version} · {s.stale ? '接口异常，正用缓存值' : '实时读取'}
      {' · '}{s.writable ? '管理员编辑后写回第三方' : '第三方只读，编辑已禁用'}
      <button className="btn" style={{ padding: '2px 8px', marginLeft: 10 }}
        onClick={() => api.getParamState().then(setS).catch(() => {})}>刷新</button>
    </div>
  );
}
