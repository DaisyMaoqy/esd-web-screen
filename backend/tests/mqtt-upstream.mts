/**
 * MQTT 上游适配器自检（阶段 1 验收脚本，不依赖第三方内网 Broker）
 *
 * 做法：进程内起一个 aedes MQTT Broker（随机端口），用 mqtt 客户端扮演「设备端」，
 * 按第三方《MQTT接口说明.md》的真实报文格式发 SensorData / SensorStat / AnalogIoState，
 * 并对 analogIoBindingsGet 回绑定关系，然后检查 MqttUpstreamClient 的归一化结果。
 *
 * 运行：cd backend && npx tsx tests/mqtt-upstream.mts
 */
import net from 'node:net';
import { createRequire } from 'node:module';

const PORT = 18831;
const DATA_TOPIC = 'esd/sensor/data';
const CMD_TOPIC = 'esd/sensor/command';

// env.ts 在导入时即刻校验 process.env，所以必须先设好再动态 import
Object.assign(process.env, {
  NODE_ENV: 'development',
  UPSTREAM_MODE: 'mqtt',
  MQTT_URL: `mqtt://127.0.0.1:${PORT}`,
  ADMIN_PASSWORD: 'AdminTest@123',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef',
  MQTT_VOLTAGE_SCALE: '1',
  MQTT_VOLTAGE_FIELD: 'elec',
  MQTT_IO_STALE_MS: '5000',
  // 缩短离线/整机停报阈值，便于在脚本内验证断流降级
  MQTT_ONLINE_TIMEOUT_MS: '12000',
  MQTT_MACHINE_SILENT_MS: '2000',
  // 本脚本的模拟网关不实现 analogIoWrite，控制命令应走「超时未回执」分支，缩短等待即可
  MQTT_COMMAND_TIMEOUT_MS: '600',
  LOG_LEVEL: 'error',
});

const require = createRequire(import.meta.url);
const { Aedes } = require('aedes') as { Aedes: new () => any };
const mqtt = require('mqtt') as typeof import('mqtt');

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/* ---------- 1. 起本地 Broker ---------- */
const broker = new Aedes();
await broker.listen(); // aedes v2：listen() 初始化持久层，之后 handle 才会处理连接
const server = net.createServer(broker.handle);
await new Promise<void>(resolve => server.listen(PORT, '127.0.0.1', resolve));

/* ---------- 2. 扮演设备端 ---------- */
const device = mqtt.connect(`mqtt://127.0.0.1:${PORT}`, { clientId: 'device-sim', protocolVersion: 4 });
await new Promise<void>((resolve, reject) => {
  device.once('connect', () => resolve());
  device.once('error', reject);
});
device.subscribe(CMD_TOPIC, { qos: 0 });

const bindings = {
  msgType: 'analogIoBindingsRet',
  machineId: 'machine-001',
  datetime: new Date().toISOString(),
  requestId: 'req-io-bindings-1',
  success: true,
  data: {
    devices: [
      {
        ip: '192.168.1.10', port: 5000,
        bindings: [
          { channel: 1, sensorNumber: 'SN000001', sensorName: 'LINE-01-静电传感器-01', threshold: 25 },
          { channel: 2, sensorNumber: 'SN000002', sensorName: 'LINE-01-静电传感器-02', threshold: 30 },
          { channel: 3, sensorNumber: 'SN000005', sensorName: 'LINE-01-静电传感器-05', threshold: 20 },
          { channel: 4, sensorNumber: 'SN000006', sensorName: 'LINE-01-静电传感器-06', threshold: 20 },
        ],
      },
      { ip: '192.168.1.11', port: 5000, bindings: [{ channel: 1, sensorNumber: 'SN000099', sensorName: 'LINE-02-离线设备', threshold: 20 }] },
      // 一风机带多传感器：同一活动 DO 通道展开两条绑定，两条都应匹配到同一台继电器
      { ip: '192.168.1.12', port: 5000, channel: 1, bindings: [
        { channel: 1, sensorNumber: 'SN000010', sensorName: 'LINE-01-共用风机-01', threshold: 500 },
        { channel: 1, sensorNumber: 'SN000011', sensorName: 'LINE-01-共用风机-02', threshold: 500 },
      ] },
    ],
  },
};

// 模拟部分上位机只在设备级维护当前 DO 路的风机阈值；通道级 threshold 缺省，
// 大屏应按当前活动通道（channel=1）兜底，而不是把网页显示成 --。
const firstIoDevice = bindings.data.devices[0];
firstIoDevice.channel = 1;
firstIoDevice.threshold = 1500;
firstIoDevice.stopThreshold = 1200;
firstIoDevice.thresholdMode = 'follow-alarm-level3';
firstIoDevice.thresholdSource = 'follow-alarm-level3';
delete (firstIoDevice.bindings[0] as { threshold?: number }).threshold;

const sensorConfig = {
  msgType: 'sensorConfigRet',
  machineId: 'machine-001',
  datetime: new Date().toISOString(),
  requestId: 'req-sensor-config-1',
  success: true,
  data: { sensors: { SN000001: { serialNumber: 'SN000001', name: '静电传感器-01', lineId: 'LINE-01', unitId: 'UNIT-01' } } },
};

device.on('message', (_t, payload) => {
  const msg = JSON.parse(payload.toString('utf8'));
  if (msg.msgType === 'analogIoBindingsGet') device.publish(DATA_TOPIC, JSON.stringify(bindings));
  if (msg.msgType === 'sensorConfigGet') device.publish(DATA_TOPIC, JSON.stringify(sensorConfig));
});

/* ---------- 3. 起被测适配器 ---------- */
const { MqttUpstreamClient } = await import('../src/upstream/mqtt.js');
const client = new MqttUpstreamClient();
await sleep(600); // 等订阅建立与绑定查询往返

/* ---------- 4. 按第三方真实格式发报文 ---------- */
const now = new Date().toISOString();
const sensorData = (sensorNumber: string, elec: number, extra: Record<string, unknown> = {}) => ({
  msgType: 'SensorData', machineId: 'machine-001', datetime: now,
  lineId: 'LINE-01', name: `静电传感器-${sensorNumber.slice(-2)}`,
  unitId: 'UNIT-01', subUnitId: 'SUB-01', svid: `SVID-${sensorNumber}`, dvid: `DVID-${sensorNumber}`,
  sensorNumber, stat: 5, elecStr: String(elec), elecStrUnit: `${elec} V`,
  elecO: elec, elec, field: elec / 10, origin: elec, alarmLevel: 0, addr: 1,
  temp: 25.6, humi: 42.8, ...extra,
});

// SN1: DO1=true 且电压报警 → run；SN2: 电压更高但 DO2=false → 必须显示 stop（真实 DO 优先）
// SN5: 电压很小但 DO3=true → 必须显示 run；SN6: 绑定在未连接设备上 → fault；SN3: 未绑定 → 按电压派生
for (const m of [
  sensorData('SN000001', 350),
  sensorData('SN000002', 900),
  sensorData('SN000003', 700),
  sensorData('SN000005', 120),
  sensorData('SN000006', 400),
  sensorData('SN000099', 500),
  sensorData('SN000010', 120),
  sensorData('SN000011', 900),
]) device.publish(DATA_TOPIC, JSON.stringify(m));

// 同一传感器重复上报：实时点位表只保留该点位最新一条，不应产生重复行
device.publish(DATA_TOPIC, JSON.stringify(sensorData('SN000003', 720)));

device.publish(DATA_TOPIC, JSON.stringify({
  msgType: 'AnalogIoState', machineId: 'machine-001', datetime: now,
  data: [
    { ip: '192.168.1.10', port: 5000, connected: true, DO1: true, DO2: false, DO3: true, DO4: false },
    { ip: '192.168.1.11', port: 5000, connected: false, DO1: false, DO2: false, DO3: false, DO4: false },
    { ip: '192.168.1.12', port: 5000, connected: true, DO1: true, DO2: false, DO3: false, DO4: false },
  ],
}));

// 传感器离线状态 → 离线事件 + 点位离线
device.publish(DATA_TOPIC, JSON.stringify({
  msgType: 'SensorStat', machineId: 'machine-001', datetime: now,
  sensorNumber: 'SN000003', state: 0, stateName: 'ComDisconnect', error: '串口 COM3 打开失败',
}));

await sleep(500);

/* ---------- 5. 断言 ---------- */
const snap = await client.fetchSnapshot();
// 点位键已升级为 machineId:sensorNumber，测试里统一用 K() 拼
const K = (sn: string, mid = 'machine-001') => `${mid}:${sn}`;
const byId = new Map(snap.points.map(p => [p.id, p]));
const expect: Array<[string, boolean, string]> = [];
const eq = (name: string, actual: unknown, wanted: unknown) =>
  expect.push([`${name} = ${JSON.stringify(actual)}（期望 ${JSON.stringify(wanted)}）`, JSON.stringify(actual) === JSON.stringify(wanted), '']);

eq('点位数', snap.points.length, 8);
eq('fanStatusAuthoritative', snap.fanStatusAuthoritative, true);
eq('SN1 电压(elec)', byId.get(K('SN000001'))?.fieldV, 350);
eq('SN1 温湿度', [byId.get(K('SN000001'))?.temperature, byId.get(K('SN000001'))?.humidity], [25.6, 42.8]);
eq('SN1 分区(lineId)', byId.get(K('SN000001'))?.area, 'LINE-01');
eq('SN1 风机(DO1=1)', byId.get(K('SN000001'))?.fanStatus, 'run');

const liveTopology = client.liveTopology();
const liveSn1 = liveTopology.links.flatMap(link => link.sensors).find(s => s.sensorNumber === 'SN000001');
const liveIo1 = liveTopology.ioDevices.find(d => d.ip === '192.168.1.10' && d.port === 5000);
eq('SN1 启动阈值支持设备级兜底', liveSn1?.fanStartV, 1500);
eq('SN1 停止阈值支持设备级兜底', liveSn1?.fanStopV, 1200);
eq('SN1 阈值来源支持设备级兜底', liveSn1?.fanThresholdMode, 'follow-alarm-level3');
eq('DO1 绑定阈值已回填', liveIo1?.bindings.find(b => b.channel === 1)?.threshold, 1500);
eq('DO1 阈值来源已回填', liveIo1?.bindings.find(b => b.channel === 1)?.thresholdMode, 'follow-alarm-level3');

eq('SN2 风机(电压报警但DO2=0)', byId.get(K('SN000002'))?.fanStatus, 'stop');
eq('SN5 风机(电压低但DO3=1)', byId.get(K('SN000005'))?.fanStatus, 'run');
eq('SN6 风机(绑定DO4=0)', byId.get(K('SN000006'))?.fanStatus, 'stop');
eq('SN099 风机(IO设备未连接)', byId.get(K('SN000099'))?.fanStatus, 'fault');
eq('共用风机-01(DO1=1)', byId.get(K('SN000010'))?.fanStatus, 'run');
eq('共用风机-02(DO1=1)', byId.get(K('SN000011'))?.fanStatus, 'run');
eq('SN3 在线(已收到离线状态)', byId.get(K('SN000003'))?.online, false);
eq('SN3 未绑定风机(显示未配置)', byId.get(K('SN000003'))?.fanStatus, 'unconfigured');
eq('SN3 未配置标签', byId.get(K('SN000003'))?.fanLabel, '未配置');
eq('离线事件条数', snap.offlineEvents.length, 1);
eq('离线事件状态名', snap.offlineEvents[0]?.status, 'ComDisconnect');
eq('实时表格每点位一条', snap.readings.length, 8);
eq('实时表格无重复点位', new Set(snap.readings.map(r => r.point)).size, snap.readings.length);
eq('网络状态', snap.overview?.networkStatus, '监测网络运行正常');

const hist = await client.fetchHistory({
  pointId: K('SN000001'),
  from: new Date(Date.now() - 60_000).toISOString(),
  to: new Date(Date.now() + 60_000).toISOString(),
  limit: 100,
});
eq('SN1 历史采样条数', hist.length, 1);

const relayProbe = await client.testRelay({ enabled: true, host: '192.168.1.10', port: 5000, slaveId: 1, doChannel: 1, reverseDirection: false });
eq('链路探测可达', relayProbe.reachable, true);

/* ---------- 5b. 多采集程序：同编号共存 ---------- */
// 第二台上位机用完全相同的 sensorNumber=SN000001 上报，两台必须各自成点，不能互相覆盖
device.publish(DATA_TOPIC, JSON.stringify(sensorData('SN000001', 880, { machineId: 'machine-002' })));
await sleep(400);
const snap2 = await client.fetchSnapshot();
const byId2 = new Map(snap2.points.map(p => [p.id, p]));
eq('多机合计点位数', snap2.points.length, 9);
eq('机1 SN1 值未被覆盖', byId2.get(K('SN000001'))?.fieldV, 350);
eq('机2 同编号独立成点', byId2.get(K('SN000001', 'machine-002'))?.fieldV, 880);

/* ---------- 5b2. 离线锁存自愈：恢复后只补发在线 SensorData(stat=5)，点位应自动回在线，不必等在线 SensorStat ---------- */
device.publish(DATA_TOPIC, JSON.stringify(sensorData('SN000003', 700)));
await sleep(400);
const snap2b = await client.fetchSnapshot();
const byId2b = new Map(snap2b.points.map(p => [p.id, p]));
eq('SN3 在线数据帧自愈历史离线锁存', byId2b.get(K('SN000003'))?.online, true);

/* ---------- 5c. 整机停报：超过 MACHINE_SILENT_MS 无任何点位上报 → 整组提前判离线 ---------- */
await sleep(2400);
const snap3 = await client.fetchSnapshot();
const silentOnline = snap3.points.filter(p => p.online);
eq('整机停报后整组离线(在线数)', silentOnline.length, 0);
eq('整机停报后点位仍保留', snap3.points.length, 9);

const blocked = await client.sendCommand(K('SN000001'), 'run', { enabled: true, host: '192.168.1.10', port: 5000, slaveId: 1, doChannel: 1, reverseDirection: false });
eq('风机控制(网关未回执)被拒绝', blocked.accepted, false);
eq('风机控制(网关未回执)提示超时', blocked.message.includes('未收到 analogIoWriteRet'), true);

/* ---------- 6. 输出与清理 ---------- */
let failed = 0;
for (const [label, ok] of expect) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
}
console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}（共 ${expect.length} 项）`);

await client.close();
device.end(true);
await new Promise<void>(resolve => server.close(() => resolve()));
broker.close(() => void 0);
process.exit(failed === 0 ? 0 : 1);
