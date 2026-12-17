import type { RelayConfig } from '../shared/types.js';
import type { FanCommand } from './UpstreamClient.js';

export type CoilAction = 'close' | 'open';

/**
 * 闭合帧/断开帧语义在后端算定，避免第三方网关与前端各自解释「反转开关方向」：
 *   常开触点（reverseDirection=false）：点「开」→ 闭合帧、点「关」→ 断开帧
 *   常闭触点（reverseDirection=true ）：点「开」→ 断开帧、点「关」→ 闭合帧
 * 独立成模块以便脱离环境变量做单元自检（见 tests/smoke.mjs）。
 */
export function coilAction(command: FanCommand, relay: Pick<RelayConfig, 'reverseDirection'>): CoilAction {
  return (command === 'run') !== relay.reverseDirection ? 'close' : 'open';
}
