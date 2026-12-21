/**
 * 现场联调自检：直连第三方/上位机 Broker，判断「MQTT 是否打通、设备是否在线」
 *
 * 与后端服务解耦：不读 src/config/env（避免被必填校验卡住），只用 mqtt 客户端。
 * 参数优先级：命令行 > 环境变量 > 默认值。
 *
 * 用法：
 *   npm run probe:mqtt                                  # 用环境变量里的 MQTT_*
 *   npm run probe:mqtt -- --url mqtt://192.168.1.50:1883 --seconds 15
 *   npm run probe:mqtt -- --url mqtt://ip:1883 --user u --pass p --topic esd/sensor/data
 *
 * 退出码：0 = 打通且收到实时数据；1 = 未打通（用于脚本化/CI 判断）
 */
import mqtt from 'mqtt';

interface Opts { url: string; user?: string; pass?: string; topic: string; machineId: string; seconds: number }

function argOf(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const seconds = Number(argOf('seconds') ?? 12);
const opts: Opts = {
  url: argOf('url') ?? process.env.MQTT_URL ?? '',
  user: argOf('user') ?? process.env.MQTT_USERNAME,
  pass: argOf('pass') ?? process.env.MQTT_PASSWORD,
  topic: argOf('topic') ?? process.env.MQTT_TOPIC_DATA ?? 'esd/sensor/data',
  machineId: argOf('machine') ?? process.env.MQTT_MACHINE_ID ?? 'machine-001',
  seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 12,
};
const cmdTopic = argOf('cmd-topic') ?? process.env.MQTT_TOPIC_COMMAND ?? 'esd/sensor/command';

const mask = (u: string): string => u.replace(/\/\/[^@/]*@/, '//***@');
const line = (s = ''): void => { console.log(s); };
const tag = (okFlag: boolean): string => (okFlag ? 'PASS' : 'FAIL');

if (!opts.url) {
  console.error('缺少 Broker 地址：请设置 MQTT_URL 或用 --url mqtt://<ip>:1883');
  process.exit(1);
}

/* ---------- 采集状态 ---------- */
const counts = new Map<string, number>();
const sensors = new Map<string, { v: number | null; at: number; stat?: number; statName?: string }>();
const ios = new Map<string, { ip: string; port: number; connected: boolean; do: boolean[]; at: number }>();
let bindingChannels = 0;
let connected = false;
let subscribed = false;
let firstMessageAt: number | null = null;

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

line(`Broker : ${mask(opts.url)}`);
line(`订阅   : ${opts.topic}   machineId=${opts.machineId}   观察 ${opts.seconds}s`);
line('');

const client = mqtt.connect(opts.url, {
  username: opts.user || undefined,
  password: opts.pass || undefined,
  clientId: `esd-probe-${Math.random().toString(36).slice(2, 8)}`,
  reconnectPeriod: 2000,
  connectTimeout: 8000,
  protocolVersion: 4,
  clean: true,
});

client.on('connect', () => {
  connected = true;
  client.subscribe(opts.topic, { qos: 0 }, err => {
    subscribed = !err;
    if (err) line(`订阅失败：${err.message}`);
    // 主动问一次绑定关系与传感器配置，便于判断 Ret 通道是否正常
    for (const msgType of ['analogIoBindingsGet', 'sensorConfigGet']) {
      client.publish(cmdTopic, JSON.stringify({ msgType, machineId: opts.machineId, requestId: `probe-${msgType}-1` }), { qos: 0 });
    }
  });
});
client.on('error', err => line(`连接错误：${err.message}`));

client.on('message', (_t, payload) => {
  firstMessageAt ??= Date.now();
  let m: Record<string, any>;
  try {
    m = JSON.parse(payload.toString('utf8')) as Record<string, any>;
  } catch {
    counts.set('非JSON', (counts.get('非JSON') ?? 0) + 1);
    return;
  }
  const type = String(m.msgType ?? '无msgType');
  counts.set(type, (counts.get(type) ?? 0) + 1);
  const now = Date.now();

  if (type === 'SensorData' && m.sensorNumber) {
    sensors.set(String(m.sensorNumber), {
      v: num(m.elec ?? m.elecO ?? m.field), at: now,
      stat: num(m.stat) ?? undefined,
    });
  } else if (type === 'SensorStat' && m.sensorNumber) {
    const cur = sensors.get(String(m.sensorNumber)) ?? { v: null, at: now };
    sensors.set(String(m.sensorNumber), { ...cur, stat: num(m.state) ?? undefined, statName: String(m.stateName ?? '') });
  } else if (type === 'AnalogIoState') {
    for (const d of Array.isArray(m.data) ? m.data : []) {
      if (!d?.ip) continue;
      ios.set(`${d.ip}:${d.port}`, {
        ip: String(d.ip), port: Number(d.port ?? 0), connected: d.connected !== false,
        do: [Boolean(d.DO1), Boolean(d.DO2), Boolean(d.DO3), Boolean(d.DO4)], at: now,
      });
    }
  } else if (type === 'analogIoBindingsRet') {
    const devs = Array.isArray(m.data?.devices ?? m.devices) ? (m.data?.devices ?? m.devices) : [];
    bindingChannels = devs.reduce((n: number, dv: any) => n + (Array.isArray(dv?.bindings) ? dv.bindings.length : 0), 0);
  }
});

await new Promise<void>(resolve => setTimeout(resolve, opts.seconds * 1000));

/* ---------- 结论 ---------- */
const now = Date.now();
const hasRealtime = [...sensors.values()].some(s => now - s.at <= 30_000);
const ioOnline = [...ios.values()].filter(i => i.connected && now - i.at <= 5000);

line('== 打通检查 ==');
line(`[${tag(connected)}] Broker 连接${connected ? '成功（收到 CONNACK）' : '失败：检查地址/端口/账号口令/防火墙'}`);
line(`[${tag(subscribed)}] 订阅 ${opts.topic}`);
line(`[${tag(firstMessageAt !== null)}] 有报文进来${firstMessageAt ? `（首条距今 ${((now - firstMessageAt) / 1000).toFixed(1)}s）` : '：主题不对、machineId 不匹配，或设备未上报'}`);
line(`[${tag(hasRealtime)}] 有 30s 内的实时采样`);
line(`[${tag(ioOnline.length > 0)}] IO/串口服务器在线 ${ioOnline.length}/${ios.size}`);
line(`[${tag(bindingChannels > 0)}] DO 绑定关系 ${bindingChannels} 路`);

line('');
line('== 报文统计 ==');
if (counts.size === 0) line('  （无）');
for (const [type, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) line(`  ${type.padEnd(24)} ${n}`);

line('');
line('== 点位（按最近报文） ==');
const rows = [...sensors.entries()].sort((a, b) => b[1].at - a[1].at);
if (rows.length === 0) line('  （无 SensorData/SensorStat）');
for (const [sn, s] of rows.slice(0, 20)) {
  const ago = ((now - s.at) / 1000).toFixed(1);
  const state = s.statName || (s.stat !== undefined ? String(s.stat) : '-');
  line(`  ${String(sn).padEnd(12)} 电压 ${String(s.v ?? '--').padStart(8)} V   ${ago}s 前   stat=${state}`);
}

line('');
line('== 模拟 IO / 串口服务器 ==');
if (ios.size === 0) line('  （无 AnalogIoState：设备端未上报，风机将回落为电压派生）');
for (const io of ios.values()) {
  const age = ((now - io.at) / 1000).toFixed(1);
  line(`  ${io.ip}:${io.port}  ${io.connected ? '在线' : '离线'}  DO=[${io.do.map(d => (d ? 1 : 0)).join(',')}]  ${age}s 前`);
}

const allPass = connected && subscribed && firstMessageAt !== null;
line('');
line(allPass ? '结论：MQTT 已打通。' : '结论：MQTT 未打通，按上面第一个 FAIL 排查。');

client.end(true);
setTimeout(() => process.exit(allPass ? 0 : 1), 200);