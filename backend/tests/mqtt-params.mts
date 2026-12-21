/**
 * MQTT 模式工艺参数持久化自检（DATA_DIR 落盘）
 *
 * 覆盖：首次建盘 → 保存写盘 → 重启读回 → 文件损坏回落种子 → 保存后自动修复
 * 运行：cd backend && npx tsx tests/mqtt-params.mts
 */
import net from 'node:net';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { Aedes } = require('aedes') as { Aedes: new () => any };

const PORT = 18834;
const DATA_DIR = resolve('tests/.tmp-params-data');
const FILE = join(DATA_DIR, 'mqtt-params.json');

Object.assign(process.env, {
  NODE_ENV: 'development',
  UPSTREAM_MODE: 'mqtt',
  MQTT_URL: `mqtt://127.0.0.1:${PORT}`,
  DATA_DIR,
  MQTT_PARAMS_FILE: 'mqtt-params.json',
  ADMIN_PASSWORD: 'AdminTest@123',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef',
  LOG_LEVEL: 'error',
});

/* 本地 Broker：让适配器连接安静，不被重连日志干扰 */
const broker = new Aedes();
await broker.listen();
const server = net.createServer(broker.handle);
await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));

rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const { MqttUpstreamClient } = await import('../src/upstream/mqtt.js');
const { defaultUpstreamParams } = await import('../src/db/store.js');

const checks: Array<[string, boolean]> = [];
const check = (label: string, ok: boolean): void => { checks.push([label, ok]); };

/* 1. 首次启动：文件不存在 → 用默认种子建盘 */
const c1 = new MqttUpstreamClient();
const p1 = await c1.fetchParams();
const seed = defaultUpstreamParams();
check('首次启动返回默认种子（version=0）', p1.version === seed.version);
check('首次启动即在 DATA_DIR 建盘', existsSync(FILE));
const onDisk1 = JSON.parse(readFileSync(FILE, 'utf8'));
check('建盘内容含 global.levels', onDisk1?.global?.levels?.level1 === seed.global.levels.level1);
check('建盘内容含链路种子', Array.isArray(onDisk1.links) && onDisk1.links.length > 0);

/* 2. 保存：写盘即时生效 */
const next = structuredClone(p1);
next.global.levels = { level1: 100, level2: 300, level3: 900 };
next.version = 7;
next.updatedAt = new Date().toISOString();
const wr = await c1.saveParams(next);
check('保存返回 accepted=true', wr.accepted === true);
const onDisk2 = JSON.parse(readFileSync(FILE, 'utf8'));
check('阈值已落盘（100/300/900）', onDisk2.global.levels.level1 === 100 && onDisk2.global.levels.level3 === 900);
check('版本号已落盘（v7）', onDisk2.version === 7);
await c1.close();

/* 3. 重启：读回上次保存值（不是回落种子） */
const c2 = new MqttUpstreamClient();
const p2 = await c2.fetchParams();
check('重启后版本号仍为 v7', p2.version === 7);
check('重启后阈值仍为 100/300/900', p2.global.levels.level1 === 100 && p2.global.levels.level3 === 900);
await c2.close();

/* 4. 文件损坏：回落种子但不崩溃，保存后自动修复 */
writeFileSync(FILE, '{ this is not json', 'utf8');
const c3 = new MqttUpstreamClient();
const p3 = await c3.fetchParams();
check('文件损坏时回落默认种子', p3.version === seed.version && p3.global.levels.level1 === 200);
const repaired = structuredClone(p3);
repaired.version = 3;
await c3.saveParams(repaired);
let repairedOk = false;
try {
  const disk3 = JSON.parse(readFileSync(FILE, 'utf8'));
  repairedOk = disk3.version === 3;
} catch { repairedOk = false; }
check('保存后文件被修复为合法 JSON', repairedOk);
await c3.close();

/* 5. 清理 */
await new Promise<void>(r => server.close(() => r()));
broker.close(() => void 0);

let failed = 0;
for (const [label, ok] of checks) { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); }
console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}（共 ${checks.length} 项）  参数文件：${FILE}`);
rmSync(DATA_DIR, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);
