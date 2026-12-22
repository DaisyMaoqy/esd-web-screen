/**
 * 端到端自检：UPSTREAM_MODE=mqtt 真实起后端进程 + 本地 aedes Broker（不依赖第三方内网）
 *
 * 覆盖阶段 1 验收里「起服务就能出数据」这一段：
 *   本地 Broker → 后端 mqtt 适配器 → SnapshotService 判级/派生 → REST /api/v1/snapshot
 * 运行：cd backend && npx tsx tests/mqtt-e2e.mts
 */
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Aedes } = require('aedes') as { Aedes: new () => any };
const mqtt = require('mqtt') as typeof import('mqtt');

const MQTT_PORT = 18833;
const API_PORT = 3100;
const BASE = `http://127.0.0.1:${API_PORT}/api/v1`;
const DATA_TOPIC = 'esd/sensor/data';
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/* 1. 本地 Broker */
const broker = new Aedes();
await broker.listen();
const server = net.createServer(broker.handle);
await new Promise<void>(resolve => server.listen(MQTT_PORT, '127.0.0.1', resolve));

/* 2. 起后端（mqtt 模式） */
const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(API_PORT),
    LOG_LEVEL: 'warn',
    UPSTREAM_MODE: 'mqtt',
    MQTT_URL: `mqtt://127.0.0.1:${MQTT_PORT}`,
    MQTT_TOPIC_DATA: DATA_TOPIC,
    MQTT_TOPIC_COMMAND: 'esd/sensor/command',
    MQTT_MACHINE_ID: 'machine-001',
    // 绑定查询是周期性的：压到 3s，避免「后端先连、设备后连」错过首次查询
    MQTT_BINDINGS_REFRESH_MS: '3000',
    UPSTREAM_POLL_INTERVAL_MS: '1000',
    DB_DRIVER: 'memory',
    DATA_DIR: './.tmp-e2e-data',
    ADMIN_PASSWORD: 'AdminTest@123',
    JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let bootLog = '';
child.stdout.on('data', d => { bootLog += String(d); });
child.stderr.on('data', d => { bootLog += String(d); });

const stop = async (code: number): Promise<never> => {
  child.kill();
  await new Promise<void>(resolve => server.close(() => resolve()));
  broker.close(() => void 0);
  process.exit(code);
};

/* 3. 等后端就绪 */
let ready = false;
for (let i = 0; i < 40; i++) {
  try {
    const r = await fetch(`${BASE}/ready`);
    if (r.status === 200 || r.status === 503) {
      const body = await r.json() as any;
      if (body?.data?.upstream === 'mqtt') { ready = true; break; }
    }
  } catch { /* 还没起来 */ }
  await sleep(500);
}
if (!ready) {
  console.log('后端未在预期时间内以 mqtt 模式就绪，启动日志：\n' + bootLog.slice(-2000));
  await stop(1);
}

/* 3.5 关掉种子链路的「模拟模式」
 * 默认种子的链路 mock=true（给无设备环境留演示值），不关会让 P01..P06 演示点位混进断言。
 * 走真实接口关：也是「链路配置」保存路径的一次端到端覆盖。 */
const ADMIN = { Authorization: 'Bearer esd-static-admin-token-2026' };
const cfgBody = (await (await fetch(`${BASE}/links`)).json() as any)?.data;
const putRes = await fetch(`${BASE}/links`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json', ...ADMIN },
  body: JSON.stringify({ links: (cfgBody.links as any[]).map(l => ({ ...l, mock: false })), areas: cfgBody.areas }),
});
if (!putRes.ok) console.log(`关闭模拟模式失败 HTTP ${putRes.status}：${await putRes.text()}`);

/* 4. 设备端发真实格式报文 */
const device = mqtt.connect(`mqtt://127.0.0.1:${MQTT_PORT}`, { clientId: 'device-e2e', protocolVersion: 4 });
await new Promise<void>((resolve, reject) => { device.once('connect', () => resolve()); device.once('error', reject); });
device.subscribe('esd/sensor/command', { qos: 0 });
device.on('message', (_t, payload) => {
  const msg = JSON.parse(payload.toString('utf8'));
  if (msg.msgType === 'analogIoBindingsGet') {
    device.publish(DATA_TOPIC, JSON.stringify({
      msgType: 'analogIoBindingsRet', machineId: 'machine-001', datetime: new Date().toISOString(),
      requestId: msg.requestId, success: true,
      data: { devices: [{
        ip: '192.168.1.10', port: 5000,
        bindings: [
          { channel: 1, sensorNumber: 'SN000001', sensorName: 'LINE-01-01', threshold: 25 },
          { channel: 2, sensorNumber: 'SN000002', sensorName: 'LINE-01-02', threshold: 30 },
          { channel: 3, sensorNumber: '', sensorName: '', threshold: 20 },
          { channel: 4, sensorNumber: '', sensorName: '', threshold: 20 },
        ],
      }] },
    }));
  }
});

const now = new Date().toISOString();
const sensorData = (sensorNumber: string, elec: number) => ({
  msgType: 'SensorData', machineId: 'machine-001', datetime: now,
  lineId: 'LINE-01', name: `静电传感器-${sensorNumber.slice(-2)}`, unitId: 'UNIT-01', subUnitId: 'SUB-01',
  svid: 'SVID', dvid: 'DVID', sensorNumber, stat: 5, elecStr: String(elec), elecStrUnit: `${elec} V`,
  elecO: elec, elec, field: elec / 10, origin: elec, alarmLevel: 0, addr: 1, temp: 26.1, humi: 45.2,
});
device.publish(DATA_TOPIC, JSON.stringify(sensorData('SN000001', 150)));  // 正常 + DO1=1 → 运行
device.publish(DATA_TOPIC, JSON.stringify(sensorData('SN000002', 2000))); // 三级报警 + DO2=0 → 待机（真实 DO 优先）
device.publish(DATA_TOPIC, JSON.stringify({
  msgType: 'AnalogIoState', machineId: 'machine-001', datetime: now,
  data: [{ ip: '192.168.1.10', port: 5000, connected: true, DO1: true, DO2: false, DO3: false, DO4: false }],
}));

await sleep(5000); // 等一轮绑定刷新 + poller + SSE 广播

/* 5. 读快照 */
const snap = await (await fetch(`${BASE}/snapshot`)).json() as any;
const points: any[] = snap?.data?.points ?? [];
/** 点位 id 是复合主键 `${machineId}:${sensorNumber}`，断言按后段 sensorNumber 取 */
const key = (p: any): string => String(p.id ?? '').split(':').pop() ?? '';
const byId = new Map(points.map((p: any) => [key(p), p]));
const checks: Array<[string, boolean]> = [
  [`点位只有收到的 2 个（演示模式已关）`, points.length === 2],
  [`SN1 电压 = 150`, byId.get('SN000001')?.fieldV === 150],
  [`SN1 等级 = 0（正常）`, byId.get('SN000001')?.level === 0],
  [`SN1 风机 = run（真实 DO1=1）`, byId.get('SN000001')?.fanStatus === 'run'],
  [`SN2 等级 = 3（2000V 判三级）`, byId.get('SN000002')?.level === 3],
  [`SN2 风机 = stop（真实 DO2=0 覆盖派生）`, byId.get('SN000002')?.fanStatus === 'stop'],
  [`SN2 风机标签中文`, byId.get('SN000002')?.fanLabel === '待机'],
  [`概览在线数 = 2`, snap?.data?.overview?.onlinePoints === 2],
  [`实时表格有数据`, (snap?.data?.readings?.length ?? 0) >= 2],
  [`网络状态为中文正常`, snap?.data?.overview?.networkStatus === '监测网络运行正常'],
];

let failed = 0;
for (const [label, ok] of checks) { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); }
console.log(`\n${failed === 0 ? '端到端全部通过' : `${failed} 项失败`}（共 ${checks.length} 项）`);
if (failed) console.log('\n后端日志片段：\n' + bootLog.slice(-3000));

device.end(true);
await stop(failed === 0 ? 0 : 1);
