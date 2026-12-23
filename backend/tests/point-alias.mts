/**
 * 物理身份归并自检（不需要 Broker，直接驱动 MqttUpstreamClient 的私有归并函数）
 *
 * 现场场景：同一串口服务器（192.168.0.233:4001）、同一从站地址（addr=1）、同一点位名称，
 * 上位机换设备/改型号时把 serialNumber 从 `M03A-01` 改成 `M03A-011`，旧编号的读数还留在内存里，
 * 于是大屏同一个传感器出现两条（其中一条永远离线）。
 *
 * 覆盖：
 *   1. 同一 ip:port + 同一从站 + 同名 → 只保留最后上报最新的那个编号
 *   2. 同名同址但**不同链路**（ip 不同）→ 不合并
 *   3. 同一 ip:port + 同一从站但**名称不同** → 不合并（那多半是真配置错，要留出来看得见）
 *   4. 只有一个编号 → 不动
 *
 * 运行：cd backend && npx tsx tests/point-alias.mts
 */
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

const DATA_DIR = resolve('tests/.tmp-alias-data');
mkdirSync(DATA_DIR, { recursive: true });

Object.assign(process.env, {
  NODE_ENV: 'test',
  UPSTREAM_MODE: 'mock',
  DB_DRIVER: 'memory',
  DATA_DIR,
  LOG_LEVEL: 'error',
});

const { MqttUpstreamClient } = await import('../src/upstream/mqtt.js');

type AnyObj = Record<string, unknown>;

/** 造一个只带归并所需字段的实例：跳过构造函数（不连 Broker），直接塞 meta / lastSeen */
const make = (rows: Array<{ id: string; name: string; ip: string; port: number | null; addr: number | null; seenMsAgo: number }>) => {
  const c = Object.create(MqttUpstreamClient.prototype) as AnyObj;
  const now = Date.now();
  (c as AnyObj).meta = new Map(rows.map(r => [r.id, {
    name: r.name, lineId: 'LineOneGZ', unitId: '', subUnitId: '', addr: r.addr,
    deviceType: '', ip: r.ip, port: r.port, rawNumber: r.id.split(':')[1], machineId: r.id.split(':')[0],
  }]));
  (c as AnyObj).lastSeen = new Map(rows.map(r => [r.id, now - r.seenMsAgo]));
  return c as { hiddenAliases: () => Set<string> };
};

let failed = 0;
const check = (title: string, got: Set<string>, want: string[]) => {
  const g = [...got].sort().join(',');
  const w = [...want].sort().join(',');
  const ok = g === w;
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${title}　隐藏=[${g}]${ok ? '' : `　期望=[${w}]`}`);
};

// 1. 换 serialNumber：旧编号隐藏，最新编号保留
check(
  '同一链路同从站同名的两个编号 → 只留最新',
  make([
    { id: 'machine-002:M03A-01', name: '单点静电传感器-01', ip: '192.168.0.233', port: 4001, addr: 1, seenMsAgo: 248_000 },
    { id: 'machine-002:M03A-011', name: '单点静电传感器-01', ip: '192.168.0.233', port: 4001, addr: 1, seenMsAgo: 175 },
  ]).hiddenAliases(),
  ['machine-002:M03A-01'],
);

// 2. 同名同址但不同链路 → 各自独立
check(
  '同名同从站但不同 ip:port → 不合并',
  make([
    { id: 'machine-001:M03A-01', name: '单点静电传感器-01', ip: '192.168.1.233', port: 4001, addr: 1, seenMsAgo: 1_000 },
    { id: 'machine-002:M03A-011', name: '单点静电传感器-01', ip: '192.168.0.233', port: 4001, addr: 1, seenMsAgo: 175 },
  ]).hiddenAliases(),
  [],
);

// 3. 同一 ip:port、同一从站但名称不同 → 不合并
check(
  '同链路同从站但名称不同 → 不合并',
  make([
    { id: 'machine-002:M03A-011', name: '单点静电传感器-01', ip: '192.168.0.233', port: 4001, addr: 1, seenMsAgo: 175 },
    { id: 'machine-002:OTHER', name: '另一台传感器', ip: '192.168.0.233', port: 4001, addr: 1, seenMsAgo: 900 },
  ]).hiddenAliases(),
  [],
);

// 4. 只有一个编号 → 不动
check(
  '单个编号 → 不隐藏任何东西',
  make([
    { id: 'machine-002:W03Z-GZ', name: '黎梓涛后面的工位', ip: '192.168.0.233', port: 4001, addr: 1, seenMsAgo: 500 },
  ]).hiddenAliases(),
  [],
);

// 5. 缺 ip / 缺从站地址（未识别链路）→ 不参与归并
check(
  '缺 ip 或从站地址 → 不参与归并',
  make([
    { id: 'machine-001:ESD-01', name: '静电传感器-01', ip: '', port: null, addr: 1, seenMsAgo: 900 },
    { id: 'machine-001:ESD-02', name: '静电传感器-01', ip: '', port: null, addr: 1, seenMsAgo: 500 },
  ]).hiddenAliases(),
  [],
);

console.log(failed === 0 ? 'PASS：物理身份归并口径符合预期' : `FAIL：${failed} 项不符合预期`);
process.exit(failed === 0 ? 0 : 1);
