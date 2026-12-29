/**
 * 告警滞回 + 连续帧确认自检（不需要 Broker，直接驱动 SnapshotService.refresh）
 *
 * 覆盖：
 *   1. 单帧弱毛刺（越限但幅度未达强尖峰、窗口内仅 1 帧）不得报警、等级不跳 1
 *   2. 弱越线滑窗多数确认（最近 3 帧 ≥2 帧越限）升档，只产生 1 条事件
 *   3. 强尖峰（|V| ≥ 阈值 ×1.25）单帧即上报，不等滑窗
 *   4. 阈值下方 5% 以内抖动不得把等级打回 0、不得关闭事件
 *   5. 明确跌破「下边界 ×(1-5%)」并连续 3 帧后，等级关闭、事件收尾
 *
 * 运行：cd backend && npx tsx tests/alarm-hysteresis.mts
 */
import { resolve } from 'node:path';
import { rmSync, mkdirSync } from 'node:fs';

const DATA_DIR = resolve('tests/.tmp-hyst-data');
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

Object.assign(process.env, {
  NODE_ENV: 'development',
  UPSTREAM_MODE: 'mock',
  DB_DRIVER: 'memory',
  DATA_DIR,
  LOG_LEVEL: 'error',
  ADMIN_PASSWORD: 'AdminTest@123',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef',
});

const { MemoryStore } = await import('../src/db/memory.js');
const { SnapshotService } = await import('../src/realtime/SnapshotService.js');
const { SnapshotStore } = await import('../src/realtime/SnapshotStore.js');
const { TrendBuffer } = await import('../src/realtime/TrendBuffer.js');
const { EventBus } = await import('../src/realtime/EventBus.js');
const { defaultUpstreamParams } = await import('../src/db/store.js');

type AnyObj = Record<string, unknown>;
const levels = { level1: 200, level2: 600, level3: 1300 };

/** 可控假上游：voltage 变量决定点位实时值，其余字段保持稳定 */
let voltage = 100;
const params = defaultUpstreamParams();
params.global.levels = levels;
// 本自检只验证滞回逻辑：默认种子配置里的「模拟模式」链路会自己生成点位与告警，先全部关掉
params.links.forEach(l => { l.mock = false; });

const fakeUpstream = {
  name: 'fake',
  async fetchSnapshot(): Promise<AnyObj> {
    return {
      points: [{
        id: 'machine-001:SN1', code: 'SENSOR · SN1', area: 'L1', name: '1',
        fieldV: voltage, level: 0, levelLabel: '无',
        fanStatus: 'stop', fanLabel: '待机', online: true,
        temperature: null, humidity: null, updatedAt: new Date().toISOString(),
      }],
      readings: [], offlineEvents: [],
      overview: { networkStatus: 'ok' },
      fanStatusAuthoritative: true,
    };
  },
  async fetchParams(): Promise<AnyObj> { return structuredClone(params); },
  diagnostics(): AnyObj { return {}; },
} as unknown as Parameters<typeof SnapshotService.prototype.constructor>[0];

const store = new MemoryStore();
await store.init();
const bus = new EventBus();
const service = new SnapshotService(
  fakeUpstream as never, store as never, new SnapshotStore(), bus, { get: async () => structuredClone(params) } as never, new TrendBuffer(500),
);

const checks: Array<[string, boolean]> = [];
const check = (label: string, ok: boolean): void => { checks.push([label, ok]); };

/** 连续推 n 帧并返回最后一帧的点位等级 */
const frames = async (v: number, n: number): Promise<number> => {
  voltage = v;
  let level = -1;
  for (let i = 0; i < n; i++) {
    const snap = await service.refresh();
    level = snap!.points[0].level;
  }
  return level;
};
const activeAlarms = async (): Promise<{ open: number; closed: number }> => {
  const { rows } = await store.listAlarmEvents({ offset: 0, limit: 100 } as never);
  return {
    open: rows.filter(r => r.status === 'active').length,
    closed: rows.filter(r => r.status !== 'active').length,
  };
};

/* 1. 单帧弱毛刺：230V 越限但未达强尖峰（<250=200×1.25），窗口内仅 1 帧 → 不得报警 */
const lvGlitch = await frames(230, 1);
check(`单帧弱毛刺后等级仍为 0（实际 ${lvGlitch}）`, lvGlitch === 0);
check(`单帧弱毛刺不产生告警事件（active=${(await activeAlarms()).open}）`, (await activeAlarms()).open === 0);

/* 2. 弱越线滑窗多数确认：230V 连续越限，第 2 帧即满足 2-of-3 → 升档，只产生 1 条事件 */
const lvOpen = await frames(230, 3);
check(`弱越线滑窗确认升到 1 级（实际 ${lvOpen}）`, lvOpen === 1);
const afterOpen = await activeAlarms();
check(`告警事件恰好 1 条未闭环（实际 ${afterOpen.open}）`, afterOpen.open === 1);

/* 3. 阈值下方 5% 以内的抖动（190V，低于 200 但高于 190=200×95%）→ 维持 1 级，事件不关 */
const lvDip = await frames(190, 5);
check(`回差带内抖动维持 1 级（实际 ${lvDip}，期望 1）`, lvDip === 1);
check(`回差带内抖动不关闭事件（closed=${(await activeAlarms()).closed}）`, (await activeAlarms()).closed === 0);

/* 4. 明确跌破回差带（180V < 190V）并持续 3 帧 → 回 0 级、事件闭环 */
const lvClear = await frames(180, 3);
check(`跌破回差带 3 帧后回到 0 级（实际 ${lvClear}）`, lvClear === 0);
const afterClear = await activeAlarms();
check(`事件已闭环（closed=${afterClear.closed}）`, afterClear.closed === 1);

/* 5. 平稳值不应产生任何新事件 */
await frames(120, 10);
check(`平稳运行不产生新事件（open=${(await activeAlarms()).open}）`, (await activeAlarms()).open === 0);

/* 6. 强尖峰：350V ≥250=200×1.25，单帧即上报，不等滑窗 */
const lvStrong = await frames(350, 1);
check(`强尖峰单帧升到 1 级（实际 ${lvStrong}）`, lvStrong === 1);
const afterStrong = await activeAlarms();
check(`强尖峰新开 1 条事件（open=${afterStrong.open}）`, afterStrong.open === 1);

/* 7. 强尖峰过后回落，连续 3 帧跌破回差带 → 回 0 级、事件闭环 */
const lvBack = await frames(120, 3);
check(`尖峰回落 3 帧后回到 0 级（实际 ${lvBack}）`, lvBack === 0);
const afterBack = await activeAlarms();
check(`事件再次闭环（closed=${afterBack.closed}）`, afterBack.closed === 2);

bus.stop();
let failed = 0;
for (const [label, ok] of checks) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
}
console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}（共 ${checks.length} 项）`);
rmSync(DATA_DIR, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);
