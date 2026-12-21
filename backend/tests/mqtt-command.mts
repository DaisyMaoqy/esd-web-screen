/**
 * 风机 DO 写命令自检（协议：docs/风机DO写命令协议-v1.md）
 *
 * 做法：进程内 aedes Broker + mqtt 客户端扮「第三方网关」，对大屏发布的 analogIoWrite
 * 分别回成功回执 / 失败回执 / 错误 requestId / 不回，检查适配器的四种结果与报文内容。
 *
 * 运行：cd backend && npx tsx tests/mqtt-command.mts
 */
import net from 'node:net';
import { createRequire } from 'node:module';

const PORT = 18835;
const DATA_TOPIC = 'esd/sensor/data';
const CMD_TOPIC = 'esd/sensor/command';
const TIMEOUT_MS = 800;

// env.ts 在导入时即刻校验 process.env，必须先设好再动态 import
Object.assign(process.env, {
  NODE_ENV: 'development',
  UPSTREAM_MODE: 'mqtt',
  MQTT_URL: `mqtt://127.0.0.1:${PORT}`,
  MQTT_MACHINE_ID: 'machine-001',
  MQTT_COMMAND_TIMEOUT_MS: String(TIMEOUT_MS),
  ADMIN_PASSWORD: 'AdminTest@123',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef',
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

/* ---------- 2. 扮演第三方网关 ---------- */
const device = mqtt.connect(`mqtt://127.0.0.1:${PORT}`, { clientId: 'gateway-sim', protocolVersion: 4 });
await new Promise<void>((resolve, reject) => {
  device.once('connect', () => resolve());
  device.once('error', reject);
});
device.subscribe(CMD_TOPIC, { qos: 0 });

interface Published { requestId: string; machineId: string; datetime: string; item: Record<string, unknown> }
const received: Published[] = [];

const reply = (requestId: string, body: Record<string, unknown>): void => {
  device.publish(DATA_TOPIC, JSON.stringify({
    msgType: 'analogIoWriteRet',
    machineId: 'machine-001',
    requestId,
    datetime: new Date().toISOString(),
    ...body,
  }));
};

device.on('message', (_t, payload) => {
  const msg = JSON.parse(payload.toString('utf8'));
  if (msg.msgType !== 'analogIoWrite') return;
  const item = msg.data?.[0] ?? {};
  received.push({ requestId: String(msg.requestId), machineId: String(msg.machineId), datetime: String(msg.datetime), item });

  switch (Number(item.channel)) {
    case 1: // 正常：回执成功并回显写入值
      reply(msg.requestId, { success: true, data: [{ ...item }] });
      break;
    case 2: // 网关拒绝
      reply(msg.requestId, { success: false, error: 'DO 通道忙，写入失败' });
      break;
    case 3: // 回执的 requestId 对不上 → 必须当作未回执
      reply('req-fan-someone-else-1', { success: true });
      break;
    default: // 通道 4：完全不回（模拟网关未实现该命令）
      break;
  }
});

/* ---------- 3. 起被测适配器 ---------- */
const { MqttUpstreamClient } = await import('../src/upstream/mqtt.js');
const client = new MqttUpstreamClient();
await sleep(600); // 等订阅与连接建立

const relay = (channel: number, extra: Record<string, unknown> = {}) => ({
  enabled: true, host: '192.168.1.10', port: 5000, slaveId: 1, doChannel: channel, reverseDirection: false, ...extra,
});

const expect: Array<[string, boolean]> = [];
const ok = (label: string, cond: boolean): void => { expect.push([label, cond]); };

/* ---------- 4. 四种结果 ---------- */
const t0 = Date.now();
const accepted = await client.sendCommand('SN000001', 'run', relay(1));
const durationOk = Date.now() - t0 < TIMEOUT_MS; // 立即回执，不该等满超时
ok(`正常回执 → accepted=${accepted.accepted}（期望 true）`, accepted.accepted === true);
ok(`正常回执 → 命中回执而非超时（耗时 ${Date.now() - t0}ms）`, durationOk && /回执/.test(accepted.message));

const rejected = await client.sendCommand('SN000002', 'run', relay(2));
ok(`网关拒绝 → accepted=${rejected.accepted}（期望 false）`, rejected.accepted === false);
ok(`网关拒绝 → 带出设备原文「DO 通道忙」（${rejected.message}）`, rejected.message.includes('DO 通道忙'));

const mismatch = await client.sendCommand('SN000003', 'run', relay(3));
ok(`requestId 不匹配 → accepted=${mismatch.accepted}（期望 false，按未回执处理）`, mismatch.accepted === false);
ok(`requestId 不匹配 → 提示未收到回执（${mismatch.message.slice(0, 40)}…）`, mismatch.message.includes('未收到 analogIoWriteRet'));

const timeout = await client.sendCommand('SN000004', 'stop', relay(4));
ok(`完全不回 → accepted=${timeout.accepted}（期望 false）`, timeout.accepted === false);
ok(`完全不回 → 提示 ${TIMEOUT_MS}ms 超时`, timeout.message.includes(`${TIMEOUT_MS}ms 内未收到`));

/* ---------- 5. 报文内容与反向接线 ---------- */
const first = received[0];
ok(`报文 msgType=analogIoWrite`, !!first && first.requestId.startsWith('req-fan-SN000001-'));
ok(`报文 machineId=${first?.machineId}`, first?.machineId === 'machine-001');
ok(`报文 datetime 为 ISO 串`, !!first && !Number.isNaN(Date.parse(first.datetime)));
ok(`报文 data[0] 指向 192.168.1.10:5000 从站1 通道1（${first?.item.ip}:${first?.item.port} / ${first?.item.slaveId} / ${first?.item.channel}）`,
  first?.item.ip === '192.168.1.10' && first?.item.port === 5000 && first?.item.slaveId === 1 && first?.item.channel === 1);
ok(`正向接线 run → value=${first?.item.value} / action=${first?.item.action}（期望 true/close）`,
  first?.item.value === true && first?.item.action === 'close');

const beforeRev = received.length;
const revRun = await client.sendCommand('SN000001', 'run', relay(1, { reverseDirection: true }));
const revRunFrame = received[beforeRev]?.item;
ok(`反向接线 run → value=${revRunFrame?.value} / action=${revRunFrame?.action}（期望 false/open）`,
  revRunFrame?.value === false && revRunFrame?.action === 'open' && revRun.accepted === true);

const beforeStop = received.length;
await client.sendCommand('SN000001', 'stop', relay(1, { reverseDirection: true }));
const revStopFrame = received[beforeStop]?.item;
ok(`反向接线 stop → value=${revStopFrame?.value} / action=${revStopFrame?.action}（期望 true/close）`,
  revStopFrame?.value === true && revStopFrame?.action === 'close');

/* ---------- 6. 断链与缺 IP ---------- */
const noHost = await client.sendCommand('SN000001', 'run', relay(1, { host: '' }));
ok(`未配置 IP → accepted=false 并提示（${noHost.message}）`, noHost.accepted === false && noHost.message.includes('未配置串口服务器 IP'));

await client.close();
const offline = await client.sendCommand('SN000001', 'run', relay(1));
ok(`MQTT 断开后下发 → accepted=${offline.accepted}（期望 false）`, offline.accepted === false && offline.message.includes('MQTT 未连接'));

/* ---------- 7. 输出与清理 ---------- */
let failed = 0;
for (const [label, pass] of expect) {
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}`);
}
console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}（共 ${expect.length} 项）`);

device.end(true);
await new Promise<void>(resolve => server.close(() => resolve()));
broker.close(() => void 0);
process.exit(failed === 0 ? 0 : 1);