/**
 * 上位机逐传感器报警阈值上报自检（不需要 Broker / 数据库）
 *
 * 覆盖：
 *   1. parseReportedLevels：alarmLevels / levels 对象、平铺 level1~3、缺省、显式 null、非法阈值
 *   2. SnapshotService 判级优先级：上位机上报 > 链路独立阈值 > 全局阈值，并核对 point.levels / levelsSource
 *   3. 上报阈值撤销后回退链路/全局阈值（并受滞回保护，不会一帧抖回）
 *   4. PointsService.effectiveLevels：详情/历史回放取阈值与快照同口径
 *
 * 运行：cd backend && npx tsx tests/alarm-levels.mts
 */
import { resolve } from 'node:path';
import { rmSync, mkdirSync } from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';

const DATA_DIR = resolve('tests/.tmp-levels-data');
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const MQTT_PORT = 18836;
Object.assign(process.env, {
  NODE_ENV: 'development',
  UPSTREAM_MODE: 'mock',
  DB_DRIVER: 'memory',
  DATA_DIR,
  LOG_LEVEL: 'error',
  ADMIN_PASSWORD: 'AdminTest@123',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef',
  // 第 5 部分 MQTT 适配器联调用的本地 Broker
  MQTT_URL: `mqtt://127.0.0.1:${MQTT_PORT}`,
});

const { parseReportedLevels } = await import('../src/upstream/mqtt.js');
const { MemoryStore } = await import('../src/db/memory.js');
const { SnapshotService } = await import('../src/realtime/SnapshotService.js');
const { SnapshotStore } = await import('../src/realtime/SnapshotStore.js');
const { TrendBuffer } = await import('../src/realtime/TrendBuffer.js');
const { EventBus } = await import('../src/realtime/EventBus.js');
const { PointsService } = await import('../src/modules/points/points.service.js');
const { defaultUpstreamParams } = await import('../src/db/store.js');

type AnyObj = Record<string, any>;
const checks: Array<[string, boolean]> = [];
const check = (label: string, ok: boolean): void => { checks.push([label, ok]); };

/* ============ 1. 报文解析 ============ */
const r1 = parseReportedLevels({ sensorNumber: 'W03Z-GZ', elec: 88.2 });
check('无阈值字段 → present=false（第三方上位机兼容）', !r1.present && r1.levels === null);
const r2 = parseReportedLevels({ alarmLevels: { level1: 200, level2: 600, level3: 1300 } });
check('alarmLevels 对象解析成功', r2.present && r2.levels?.level1 === 200 && r2.levels.level2 === 600 && r2.levels.level3 === 1300);
const r3 = parseReportedLevels({ levels: { level1: 100, level2: 300, level3: 900 } });
check('levels 对象别名解析成功', r3.present && r3.levels?.level2 === 300);
const r4 = parseReportedLevels({ level1: 50, level2: 150, level3: 400 });
check('平铺 level1/2/3 解析成功', r4.present && r4.levels?.level3 === 400);
const r5 = parseReportedLevels({ alarmLevels: null });
check('显式 null → 回退（explicitNull=true，不告警）', r5.present && r5.levels === null && r5.explicitNull);
const r6 = parseReportedLevels({ alarmLevels: { level1: 600, level2: 200, level3: 1300 } });
check('大小顺序非法 → 视为无效（levels=null）', r6.present && r6.levels === null && !r6.explicitNull);
const r7 = parseReportedLevels({ alarmLevels: { level1: 200, level2: 600, level3: 5000 } });
check('三级 > 3000 → 视为无效', r7.present && r7.levels === null);
const r8 = parseReportedLevels({ alarmLevels: { level1: 0, level2: 600, level3: 1300 } });
check('一级 ≤ 0 → 视为无效', r8.present && r8.levels === null);

/* ============ 2~3. SnapshotService 判级优先级 ============ */
const params = defaultUpstreamParams();
params.global.levels = { level1: 200, level2: 600, level3: 1300 };
// 只测优先级：关掉默认种子里的模拟链路
params.links = [{
  linkId: 'L1', host: '192.168.0.233', port: 4002, interval: 1000, timeout: 2000, retries: 1,
  protocol: 'rtu', mock: false, enabled: true,
  slaves: [{
    slave: 2, deviceId: 'machine-001:P2', label: 'AREA-P2',
    levels: { level1: 150, level2: 400, level3: 1000 },
  }],
}] as never;

const volt: Record<string, number> = { 'machine-001:P1': 350, 'machine-001:P2': 450, 'machine-001:P3': 350 };
let reported: Record<string, { level1: number; level2: number; level3: number }> = {
  'machine-001:P1': { level1: 100, level2: 300, level3: 900 },
};
const mkPoint = (id: string, name: string) => ({
  id, machineId: 'machine-001', code: id.split(':')[1], area: 'L1', name,
  fieldV: volt[id], level: 0, levelLabel: '无',
  fanStatus: 'stop', fanLabel: '待机', online: true,
  temperature: null, humidity: null, updatedAt: new Date().toISOString(),
});
const fakeUpstream = {
  name: 'fake',
  async fetchSnapshot(): Promise<AnyObj> {
    return {
      points: [mkPoint('machine-001:P1', 'P1'), mkPoint('machine-001:P2', 'P2'), mkPoint('machine-001:P3', 'P3')],
      readings: [], offlineEvents: [], overview: { networkStatus: 'ok' }, fanStatusAuthoritative: true,
    };
  },
  reportedLevels: () => structuredClone(reported),
  diagnostics(): AnyObj { return {}; },
} as never;

const store = new MemoryStore();
await store.init();
const bus = new EventBus();
const service = new SnapshotService(
  fakeUpstream as never, store as never, new SnapshotStore(), bus,
  { get: async () => structuredClone(params) } as never, new TrendBuffer(500),
);
const frames = async (n: number): Promise<AnyObj> => {
  let snap: AnyObj | null = null;
  for (let i = 0; i < n; i++) snap = await service.refresh();
  return snap!;
};
const ptOf = (snap: AnyObj, id: string): AnyObj => snap.points.find((p: AnyObj) => p.id === id);

let snap = await frames(3);
const p1 = ptOf(snap, 'machine-001:P1');
check(`P1 用上位机上报阈值判为 2 级（实际 ${p1.level}，全局阈值会判 1 级）`, p1.level === 2);
check(`P1 levelsSource=device（实际 ${p1.levelsSource}）`, p1.levelsSource === 'device');
check(`P1 快照带出生效阈值 100/300/900（实际 ${p1.levels?.level1}/${p1.levels?.level2}/${p1.levels?.level3}）`,
  p1.levels?.level1 === 100 && p1.levels?.level2 === 300 && p1.levels?.level3 === 900);
const p2 = ptOf(snap, 'machine-001:P2');
check(`P2 用链路独立阈值判为 2 级（实际 ${p2.level}，全局阈值会判 1 级）`, p2.level === 2);
check(`P2 levelsSource=channel（实际 ${p2.levelsSource}）`, p2.levelsSource === 'channel');
const p3 = ptOf(snap, 'machine-001:P3');
check(`P3 无上报/独立阈值 → 回落全局判 1 级（实际 ${p3.level}）`, p3.level === 1);
check(`P3 levelsSource=global（实际 ${p3.levelsSource}）`, p3.levelsSource === 'global');
check('P3 阈值=全局 200/600/1300', p3.levels?.level1 === 200 && p3.levels?.level2 === 600 && p3.levels?.level3 === 1300);

// 上报优先级高于链路独立阈值（同一 P2 同时配置独立阈值 + 上报 300/500/800）
reported = { 'machine-001:P1': { level1: 100, level2: 300, level3: 900 }, 'machine-001:P2': { level1: 300, level2: 500, level3: 800 } };
volt['machine-001:P2'] = 520; // 独立阈值 400 会判 2 级，上报阈值 500 也判 2 级 → 换 350：独立 150→2 级，上报 300→1 级
volt['machine-001:P2'] = 350;
snap = await frames(4);
const p2b = ptOf(snap, 'machine-001:P2');
check(`P2 同时有上报与独立阈值时以上报为准（1 级，实际 ${p2b.level}）`, p2b.level === 1);
check(`P2 levelsSource=device（实际 ${p2b.levelsSource}）`, p2b.levelsSource === 'device');

// 撤销上报（显式 null / 字段消失）：P1 阈值回退全局，电压降到 250 后在滞回确认下回 1 级
reported = {};
volt['machine-001:P1'] = 250;
snap = await frames(4);
const p1b = ptOf(snap, 'machine-001:P1');
check(`撤销上报后 P1 回退全局阈值（1 级，实际 ${p1b.level}）`, p1b.level === 1);
check(`撤销上报后 P1 levelsSource=global（实际 ${p1b.levelsSource}）`, p1b.levelsSource === 'global');

/* ============ 4. PointsService.effectiveLevels ============ */
reported = { 'machine-001:P1': { level1: 100, level2: 300, level3: 900 } };
const pointsSvc = new PointsService({
  upstream: { reportedLevels: () => structuredClone(reported) },
  params: { get: async () => structuredClone(params) },
} as never);
const e1 = await pointsSvc.effectiveLevels('machine-001:P1');
const e2 = await pointsSvc.effectiveLevels('machine-001:P2');
const e3 = await pointsSvc.effectiveLevels('machine-001:P3');
check('effectiveLevels：P1 上报阈值 priority device', e1.source === 'device' && e1.levels.level2 === 300);
check('effectiveLevels：P2 链路独立阈值 priority channel', e2.source === 'channel' && e2.levels.level1 === 150);
check('effectiveLevels：P3 回落全局阈值 priority global', e3.source === 'global' && e3.levels.level1 === 200);

/* ============ 5. MQTT 适配器联调：sensorConfigRet / SensorData 携带 alarmLevels ============ */
const require = createRequire(import.meta.url);
const { Aedes } = require('aedes') as { Aedes: new () => any };
const mqttLib = require('mqtt') as typeof import('mqtt');
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
const broker = new Aedes();
await broker.listen();
const mqServer = net.createServer(broker.handle);
await new Promise<void>(r => mqServer.listen(MQTT_PORT, '127.0.0.1', r));
const device = mqttLib.connect(`mqtt://127.0.0.1:${MQTT_PORT}`, { clientId: 'levels-device-sim', protocolVersion: 4 });
await new Promise<void>((res, rej) => { device.once('connect', () => res()); device.once('error', rej); });

const { MqttUpstreamClient } = await import('../src/upstream/mqtt.js');
const mqClient = new MqttUpstreamClient();
await sleep(500);

// 5.1 sensorConfigRet：逐传感器 alarmLevels（我方上位机约定）
device.publish('esd/sensor/data', JSON.stringify({
  msgType: 'sensorConfigRet', machineId: 'machine-001', datetime: '2026-12-23T13:36:33.775', requestId: 'req-sc-1', success: true,
  data: {
    sensors: {
      'W03Z-GZ': { serialNumber: 'W03Z-GZ', name: '黎梓涛后面的工位', lineId: 'lineOne', alarmLevels: { level1: 120, level2: 380, level3: 880 } },
      'NO-LEVELS': { serialNumber: 'NO-LEVELS', name: '第三方风格无阈值', lineId: 'lineOne' },
      'BAD-LEVELS': { serialNumber: 'BAD-LEVELS', name: '非法阈值', lineId: 'lineOne', alarmLevels: { level1: 500, level2: 200, level3: 900 } },
    },
  },
}));
await sleep(250);
let rl = mqClient.reportedLevels();
check('sensorConfigRet：alarmLevels 入库到上报阈值表（120/380/880）',
  rl['machine-001:W03Z-GZ']?.level1 === 120 && rl['machine-001:W03Z-GZ']?.level2 === 380 && rl['machine-001:W03Z-GZ']?.level3 === 880);
check('sensorConfigRet：未带阈值的传感器不出现（回退）', rl['machine-001:NO-LEVELS'] === undefined);
check('sensorConfigRet：非法阈值被忽略（回退）', rl['machine-001:BAD-LEVELS'] === undefined);

// 5.2 SensorData：帧内 alarmLevels 更新 + 显式 null 撤销
device.publish('esd/sensor/data', JSON.stringify({
  msgType: 'SensorData', machineId: 'machine-001', datetime: '2026-12-23T13:36:34.000', sensorNumber: 'W03Z-GZ',
  elec: 90, elecO: 90, field: 9, stat: 5, alarmLevel: 0, alarmLevels: { level1: 150, level2: 400, level3: 900 },
}));
await sleep(200);
rl = mqClient.reportedLevels();
check('SensorData：帧内 alarmLevels 更新上报阈值（150/400/900）',
  rl['machine-001:W03Z-GZ']?.level1 === 150 && rl['machine-001:W03Z-GZ']?.level3 === 900);
device.publish('esd/sensor/data', JSON.stringify({
  msgType: 'SensorData', machineId: 'machine-001', datetime: '2026-12-23T13:36:35.000', sensorNumber: 'W03Z-GZ',
  elec: 90, elecO: 90, field: 9, stat: 5, alarmLevel: 0, alarmLevels: null,
}));
await sleep(200);
rl = mqClient.reportedLevels();
check('SensorData：alarmLevels=null 撤销上报（回退）', rl['machine-001:W03Z-GZ'] === undefined);
// 5.3 第三方风格 SensorData（无 alarmLevels）不报错、不改阈值表
device.publish('esd/sensor/data', JSON.stringify({
  msgType: 'SensorData', machineId: 'machine-001', datetime: '2026-12-23T13:36:36.000', sensorNumber: 'W03Z-GZ',
  elec: 90, elecO: 90, field: 9, stat: 5, alarmLevel: 0,
}));
await sleep(200);
check('第三方风格 SensorData（无阈值字段）可正常消费', mqClient.reportedLevels()['machine-001:W03Z-GZ'] === undefined);

await mqClient.close();
device.end();
await new Promise<void>(r => mqServer.close(() => r()));
broker.close(() => void 0);

bus.stop();
let failed = 0;
for (const [label, ok] of checks) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
}
console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}（共 ${checks.length} 项）`);
rmSync(DATA_DIR, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);