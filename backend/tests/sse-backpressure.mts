/**
 * SSE 背压保护自检（假 Response，不占端口）
 *
 * 覆盖：
 *   1. 积压低于高水位 → 正常写入
 *   2. 积压超过 256KB → 本帧跳过（丢帧保内存），不写入
 *   3. 积压回落（客户端追上）→ 恢复写入、跳过计数清零
 *   4. 积压超硬上限 1MB / 连续跳帧过多 → 主动 end()，让 EventSource 重连
 *
 * 运行：cd backend && npx tsx tests/sse-backpressure.mts
 */
Object.assign(process.env, { LOG_LEVEL: 'error' });

const { EventBus } = await import('../src/realtime/EventBus.js');

/** 假 Response：只实现 EventBus 用到的 writableLength / write / end / 状态位 */
const fakeRes = (initBacklog = 0) => {
  const state = { backlog: initBacklog, written: 0, ended: false, chunks: [] as string[] };
  const res = {
    writableEnded: false,
    destroyed: false,
    get writableLength(): number { return state.backlog; },
    write(chunk: string): boolean { state.written++; state.chunks.push(chunk); return true; },
    end(): void { state.ended = true; res.writableEnded = true; },
  };
  return { res: res as unknown as import('express').Response, state };
};

const checks: Array<[string, boolean]> = [];
const check = (label: string, ok: boolean): void => { checks.push([label, ok]); };

const bus = new EventBus();

/* 1. 正常客户端 */
const fast = fakeRes(1024);
const off = bus.add(fast.res);
bus.broadcast('snapshot', { a: 1 });
check(`正常客户端收到帧（written=${fast.state.written}，含 connected 首帧应为 2）`, fast.state.written === 2);

/* 2. 积压过深：丢帧不写 */
const slow = fakeRes(300 * 1024);
const offSlow = bus.add(slow.res);
bus.broadcast('snapshot', { a: 2 });
check(`积压 300KB 时跳过本帧（written=${slow.state.written}，含 connected 首帧应仍为 1）`, slow.state.written === 1);
check(`正常客户端仍收到（written=${fast.state.written}）`, fast.state.written === 3);

/* 3. 客户端追上：积压回落 → 恢复写入 */
slow.state.backlog = 8 * 1024;
bus.broadcast('snapshot', { a: 3 });
check(`积压回落后恢复写入（written=${slow.state.written}）`, slow.state.written === 2);

/* 4. 硬上限：1MB 积压 → 主动断开 */
slow.state.backlog = 1200 * 1024;
bus.broadcast('snapshot', { a: 4 });
check(`超硬上限主动 end（ended=${slow.state.ended}）`, slow.state.ended === true);
check(`断开后客户端数只剩 1（size=${bus.size}）`, bus.size === 1);

/* 5. 连续跳帧计数：积压一直在 300KB，跳过 300 帧后断开 */
const stuck = fakeRes(300 * 1024);
bus.add(stuck.res);
for (let i = 0; i < 301; i++) bus.broadcast('snapshot', { i });
check(`连续跳帧超限后断开（ended=${stuck.state.ended}）`, stuck.state.ended === true);

off(); offSlow();
bus.stop();
let failed = 0;
for (const [label, ok] of checks) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
}
console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}（共 ${checks.length} 项）`);
process.exit(failed === 0 ? 0 : 1);
