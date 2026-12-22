/**
 * MQTT 原始报文日志的自检（不连 Broker，只测落盘/轮转/截断/tail）。
 * 用法：npx tsx tests/rawlog.mts
 */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'esd-rawlog-'));
process.env.DATA_DIR = dir;
process.env.NODE_ENV = 'development';
process.env.MQTT_RAW_LOG = 'on';
process.env.MQTT_RAW_LOG_MAX_BYTES = '65536';
process.env.MQTT_RAW_LOG_KEEP = '2';
process.env.MQTT_RAW_LOG_MAX_PAYLOAD = '256';

const { MqttRawLog } = await import('../src/upstream/rawLog.js');
const log = new MqttRawLog();
await log.init();
const file = log.path;

// 1) 正常报文 + 大报文截断
log.record('in', 'esd/sensor/data', Buffer.from(JSON.stringify({ msgType: 'SensorData', machineId: 'machine-001', elec: 58.3 })), { qos: 1, msgType: 'SensorData' });
log.record('in', 'esd/sensor/data', 'X'.repeat(1000), { msgType: 'Big' });
log.event('connect', { url: 'mqtt://example' });
await log.close();

const lines = (await readFile(file, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
assert.equal(lines.length, 3, '应有 3 行');
assert.equal(lines[0].dir, 'in');
assert.equal(lines[0].msgType, 'SensorData');
assert.equal(lines[0].payload.includes('SensorData'), true);
assert.equal(lines[1].truncated, true, '超长报文应标记 truncated');
assert.equal(lines[1].bytes, 1000, 'bytes 记录原始长度');
assert.equal(lines[1].payload.length, 256, 'payload 应截断到上限');
assert.equal(lines[2].event, 'connect');
console.log('✔ 落盘字段/截断/事件 ✓');

// 2) 轮转：写超过 maxBytes 触发，保留 keep 份
for (let i = 0; i < 300; i += 1) log.record('in', 'esd/sensor/data', 'Y'.repeat(240), { msgType: 'Spam' });
await log.close();
const files = (await readdir(dir)).sort();
assert.ok(files.includes('mqtt-raw.log'), '当前文件存在');
assert.ok(files.includes('mqtt-raw.log.1'), '应轮转出 .1');
assert.ok(!files.includes('mqtt-raw.log.3'), 'keep=2 不应出现 .3');
console.log('✔ 轮转与保留份数 ✓ ' + files.join(', '));

// 3) tail 只取尾部 N 行
const t = await log.tail(5);
assert.equal(t.lines.length, 5);
assert.equal(JSON.parse(t.lines[0]).dir, 'in');
console.log('✔ tail 取最近 5 行 ✓');

// 4) 二进制报文（非法 UTF-8）改 base64 落盘，保证可还原
log.record('in', 'esd/sensor/data', Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x80, 0x81]));
await log.close();
const binLine = JSON.parse((await readFile(file, 'utf8')).trim().split('\n').pop() as string);
assert.equal(binLine.encoding, 'base64');
assert.equal(Buffer.from(binLine.payload, 'base64').length, 6);
console.log('✔ 二进制报文 base64 落盘 ✓');

await rm(dir, { recursive: true, force: true });
console.log('全部通过');
