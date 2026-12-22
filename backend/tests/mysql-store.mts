/**
 * MySQL 8.0 驱动（MysqlStore）自检：对着真实 MySQL 跑一遍 Store 全契约。
 *
 * 前置：需要一个可连接的 MySQL 8.0 与具备建库建表权限的账号，通过 MYSQL_TEST_URL 传入，默认
 *   mysql://root@127.0.0.1:13306/esd_screen_test
 * 运行：cd backend && MYSQL_TEST_URL="mysql://root@127.0.0.1:13306/esd_screen_test" npx tsx tests/mysql-store.mts
 *
 * 覆盖：自动建库 → 迁移幂等 → 阈值读写 → 链路整份保存/恢复 → 风机配置 upsert →
 *       审计倒序 → 告警写入/关闭/过滤/分页 → 刷新令牌一次性消费 → 用户增删改查 → 时间毫秒往返
 */
import { createConnection } from 'mysql2/promise';

const URL_ = process.env.MYSQL_TEST_URL ?? 'mysql://root@127.0.0.1:13306/esd_screen_test';
const u = new URL(URL_);
const DB_NAME = decodeURIComponent(u.pathname.replace(/^\//, ''));
const SERVER = {
  host: u.hostname, port: u.port ? Number(u.port) : 3306,
  user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
};

Object.assign(process.env, {
  NODE_ENV: 'development',
  DB_DRIVER: 'mysql',
  DATABASE_URL: URL_,
  UPSTREAM_MODE: 'mock',
  ADMIN_PASSWORD: 'AdminTest@123',
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef',
  LOG_LEVEL: 'error',
});

const checks: Array<[string, boolean]> = [];
const check = (label: string, ok: boolean): void => { checks.push([label, ok]); };
/**
 * 递归按 key 排序后比较：MySQL 的 JSON 类型会把对象键重排，
 * 键序无业务含义，故不能用 JSON.stringify 直接比。
 */
function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map(k => [k, norm(o[k])]));
  }
  return v;
}
const eq = (label: string, a: unknown, b: unknown): void => {
  const ok = JSON.stringify(norm(a)) === JSON.stringify(norm(b));
  checks.push([`${label}（实际 ${JSON.stringify(a)}，期望 ${JSON.stringify(b)}）`, ok]);
};

/* 1. 先用服务器连接删掉测试库，交给 store.init() 自动建（同时验证 ER_BAD_DB_ERROR 自愈） */
{
  const c = await createConnection(SERVER);
  await c.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
  await c.end();
}

const { MysqlStore } = await import('../src/db/mysql.js');
const { DEFAULT_GLOBAL_CONFIG } = await import('../src/db/store.js');
const { env } = await import('../src/config/env.js');

const store = new MysqlStore();
await store.init();
check('自动建库 + 首次 init 不抛错', true);

/* 2. 迁移幂等：再 init 一次不应报错（CREATE TABLE IF NOT EXISTS / ON DUPLICATE KEY） */
{
  const again = new MysqlStore();
  await again.init();
  await again.close();
  check('迁移可重复执行（幂等）', true);
}

/* 3. 表结构就位 */
{
  const c = await createConnection({ ...SERVER, database: DB_NAME });
  const [rows] = await c.query(
    `SELECT table_name AS t FROM information_schema.tables WHERE table_schema=? ORDER BY table_name`, [DB_NAME],
  );
  const names = (rows as Array<{ t: string }>).map(r => r.t);
  eq('建表清单', names, ['acq_backup', 'acq_link', 'acq_meta', 'alarm_event', 'app_user', 'area_option', 'command_audit', 'fan_config', 'global_config', 'refresh_token', 'sensor_history']);
  const [cols] = await c.query(
    `SELECT column_name AS c, data_type AS d, datetime_precision AS p FROM information_schema.columns
     WHERE table_schema=? AND table_name='acq_link' AND column_name IN ('slaves','updated_at','mock')`, [DB_NAME],
  );
  const colMap = Object.fromEntries((cols as Array<{ c: string; d: string; p: number | null }>).map(r => [r.c, r.d]));
  const precision = Object.fromEntries((cols as Array<{ c: string; d: string; p: number | null }>).map(r => [r.c, r.p]));
  eq('JSON 列类型', colMap.slaves, 'json');
  eq('时间列 DATETIME 精度=3（毫秒）', precision.updated_at, 3);
  eq('布尔列类型', colMap.mock, 'tinyint');
  await c.end();
}

await store.ping();
check('ping 通过', true);

/* 4. 全局阈值：迁移里已播种，读回应与 DEFAULT_GLOBAL_CONFIG 一致 */
eq('首次读取全局阈值=默认种子', await store.getGlobalConfig(), DEFAULT_GLOBAL_CONFIG);

const newGlobal = { levels: { level1: 111, level2: 555, level3: 999 }, buzzer: { enabled: true, lv1: false, lv2: true, lv3: true } };
await store.saveGlobalConfig(newGlobal);
eq('保存后读回全局阈值', await store.getGlobalConfig(), newGlobal);
await store.saveGlobalConfig(newGlobal);
eq('重复保存不产生重复行（upsert）', await store.getGlobalConfig(), newGlobal);

/* 5. 链路配置：空库首读 → 保存 → 版本号 → 恢复上一版 */
const empty = await store.getAcqConfig();
eq('空库首读链路为空', empty.links.length, 0);
eq('空库首读版本号 0', empty.version, 0);

const linkA = {
  linkId: 'L1', host: '192.168.1.174', port: 4001, interval: 1000, timeout: 2000, retries: 1,
  protocol: 'rtu' as const, mock: true, enabled: true,
  slaves: [
    { slave: 1, deviceId: 'P01', label: 'CELL-IN_CV', levels: null },
    { slave: 2, deviceId: 'P02', label: 'CELL-AP2', levels: null },
  ],
};
const areas = [{ prefix: 'CELL-', name: 'CELL' }, { prefix: 'CF-', name: 'CF' }];
const saved1 = await store.saveAcqConfig({ links: [linkA], areas });
eq('保存后版本号 +1', saved1.version, 1);
eq('链路字段往返一致（含 JSON slaves）', saved1.links[0], linkA);
eq('厂区字段往返一致', saved1.areas, areas);

const linkB = { ...linkA, linkId: 'L2', host: '10.0.0.9', port: 4002, enabled: false, mock: false };
const saved2 = await store.saveAcqConfig({ links: [linkB, linkA], areas });
eq('保存后版本号 +2', saved2.version, 2);
eq('列表按 sort_order 保序', saved2.links.map(l => l.linkId), ['L2', 'L1']);
eq('enabled/mock 布尔往返', [saved2.links[0].enabled, saved2.links[0].mock], [false, false]);

const restored = await store.restoreAcqConfig();
eq('恢复上一版后回到单链路', restored?.links.map(l => l.linkId), ['L1']);
eq('恢复后版本号回到 1', restored?.version, 1);
eq('再次恢复：切回上一版（L2,L1）', (await store.restoreAcqConfig())?.links.map(l => l.linkId), ['L2', 'L1']);

/* 6. 风机配置 */
const fanTs = '2026-12-21T06:30:51.257Z';
const fanCfg = {
  pointId: 'P01', enabled: true, autoMode: true, startThresholdV: 800, stopThresholdV: 300,
  relay: { enabled: true, host: '192.168.1.9', port: 3022, slaveId: 2, doChannel: 3, reverseDirection: true },
  updatedAt: fanTs,
};
eq('首次 upsert 风机配置', await store.upsertFanConfig(fanCfg), fanCfg);
eq('风机配置按 id 读回', await store.getFanConfig('P01'), fanCfg);
await store.upsertFanConfig({ ...fanCfg, autoMode: false, startThresholdV: 900 });
const fanAfter = await store.getFanConfig('P01');
eq('二次 upsert 覆盖而非新增', [fanAfter?.autoMode, fanAfter?.startThresholdV], [false, 900]);
eq('风机配置列表长度 1', (await store.listFanConfigs()).length, 1);
eq('不存在的点位返回 null', await store.getFanConfig('NOPE'), null);

/* 7. 审计：写入 + 倒序 */
await store.insertAudit({
  id: 'aud-1', pointId: 'P01', command: 'run', source: 'manual', operator: 'admin',
  result: 'accepted', message: '已下发', createdAt: '2026-12-21T06:00:00.000Z',
});
await store.insertAudit({
  id: 'aud-2', pointId: 'P02', command: 'stop', source: 'auto', operator: 'system',
  result: 'rejected', message: '第三方未提供 DO 写命令', createdAt: '2026-12-21T07:00:00.000Z',
});
const audits = await store.listAudit(10);
eq('审计按时间倒序', audits.map(a => a.id), ['aud-2', 'aud-1']);
eq('审计时间毫秒往返一致', audits[0].createdAt, '2026-12-21T07:00:00.000Z');

/* 8. 告警记录：写入 → 查询 → 过滤 → 关闭 → 分页 */
const alarmActive = {
  id: 'al-1', pointId: 'P01', area: 'CELL', level: 2 as const, peakV: 1234.5,
  startTime: '2026-12-21T05:00:00.000Z', endTime: null, status: 'active' as const,
};
await store.insertAlarmEvent(alarmActive);
await store.insertAlarmEvent({
  id: 'al-2', pointId: 'P02', area: 'CF', level: 1 as const, peakV: 260.25,
  startTime: '2026-12-21T04:00:00.000Z', endTime: '2026-12-21T04:10:00.000Z', status: 'closed' as const,
});
const all = await store.listAlarmEvents({ limit: 50, offset: 0 });
eq('告警总数', all.total, 2);
eq('告警按开始时间倒序', all.rows.map(r => r.id), ['al-1', 'al-2']);
eq('未结束的 endTime 为 null', all.rows[0].endTime, null);
eq('peakV 小数往返', all.rows[0].peakV, 1234.5);

eq('按状态过滤 active', (await store.listAlarmEvents({ status: 'active', limit: 50, offset: 0 })).rows.map(r => r.id), ['al-1']);
eq('按等级过滤 1', (await store.listAlarmEvents({ level: 1, limit: 50, offset: 0 })).rows.map(r => r.id), ['al-2']);
eq('按点位过滤', (await store.listAlarmEvents({ pointId: 'P02', limit: 50, offset: 0 })).total, 1);
eq('按厂区过滤', (await store.listAlarmEvents({ area: 'CELL', limit: 50, offset: 0 })).total, 1);

const page = await store.listAlarmEvents({ limit: 1, offset: 1 });
eq('分页：第 2 条', page.rows.map(r => r.id), ['al-2']);
eq('分页时 total 仍是全量', page.total, 2);

await store.closeAlarmEvents('P01', '2026-12-21T05:20:00.000Z');
const closed = await store.listAlarmEvents({ pointId: 'P01', limit: 10, offset: 0 });
eq('关闭后状态变 closed', closed.rows[0].status, 'closed');
eq('关闭后写入 endTime', closed.rows[0].endTime, '2026-12-21T05:20:00.000Z');
eq('关闭后 active 过滤为空', (await store.listAlarmEvents({ status: 'active', limit: 10, offset: 0 })).total, 0);

/* 9. 历史采样：写入 → 时间窗查询 → 总数/截断 → 保留期清理 */
await store.appendHistory([
  { pointId: 'P01', t: '2026-12-21T05:00:00.000Z', v: 210.5, level: 1, temperature: null, humidity: null },
  { pointId: 'P01', t: '2026-12-21T05:00:05.000Z', v: 640.25, level: 2, temperature: 23.5, humidity: 41.5 },
  { pointId: 'P01', t: '2026-12-21T05:00:10.000Z', v: -1400.75, level: 3, temperature: null, humidity: null },
  { pointId: 'P02', t: '2026-12-21T05:00:05.000Z', v: 55, level: 0, temperature: null, humidity: null },
]);
const hq = await store.queryHistory('P01', '2026-12-21T04:59:00.000Z', '2026-12-21T05:01:00.000Z', 100);
eq('历史按点位过滤 + 时间正序', hq.rows.map(r => r.v), [210.5, 640.25, -1400.75]);
eq('历史窗口内总数', hq.total, 3);
eq('历史毫秒时间往返', hq.rows[1].t, '2026-12-21T05:00:05.000Z');
eq('历史温湿度往返', [hq.rows[1].temperature, hq.rows[1].humidity], [23.5, 41.5]);
eq('历史空值保持 null', hq.rows[0].temperature, null);
const hTrunc = await store.queryHistory('P01', '2026-12-21T04:59:00.000Z', '2026-12-21T05:01:00.000Z', 2);
eq('超上限取最近一段', hTrunc.rows.map(r => r.v), [640.25, -1400.75]);
eq('超上限时 total 仍是窗口总数', hTrunc.total, 3);
const hOut = await store.queryHistory('P01', '2026-12-20T00:00:00.000Z', '2026-12-20T23:00:00.000Z', 100);
eq('窗口外查不到', hOut.total, 0);
eq('保留期清理删除更早的采样', await store.pruneHistory('2026-12-21T05:00:06.000Z'), 3);
eq('清理后只剩晚于 cutoff 的', (await store.queryHistory('P01', '2026-12-21T04:00:00.000Z', '2026-12-21T06:00:00.000Z', 100)).total, 1);

/* 10. 刷新令牌：一次性消费（SELECT FOR UPDATE + DELETE 事务） */
const hash = 'a'.repeat(64);
await store.saveRefreshToken(hash, '2030-01-01T00:00:00.000Z', 'user-1');
eq('首次消费返回 userId', await store.takeRefreshToken(hash), 'user-1');
eq('二次消费返回 null（已轮换删除）', await store.takeRefreshToken(hash), null);

await store.saveRefreshToken(hash, '2020-01-01T00:00:00.000Z', 'user-1');
eq('过期令牌不可消费', await store.takeRefreshToken(hash), null);

const hash2 = 'b'.repeat(64);
await store.saveRefreshToken(hash2, '2030-01-01T00:00:00.000Z', 'user-2');
await store.saveRefreshToken(hash2, '2031-01-01T00:00:00.000Z', 'user-3');
eq('同一 hash 重复保存=覆盖 userId', await store.takeRefreshToken(hash2), 'user-3');

const hash3 = 'c'.repeat(64);
await store.saveRefreshToken(hash3, '2030-01-01T00:00:00.000Z', 'user-1');
await store.deleteRefreshToken(hash3);
eq('显式删除后不可消费', await store.takeRefreshToken(hash3), null);

/* 11. 用户：增 / 查 / 列 / 改（停用+升版本号）/ 删 */
const user = {
  id: 'u-1', username: 'alice', passwordHash: 'salt$hash', role: 'admin' as const,
  enabled: true, ver: 1, createdAt: '2026-12-20T01:02:03.004Z', lastLoginAt: null,
};
await store.insertUser(user);
eq('按用户名查回', await store.getUserByUsername('alice'), user);
eq('按 id 查回', await store.getUserById('u-1'), user);
eq('用户列表含 alice', (await store.listUsers()).map(x => x.username), ['alice']);

await store.updateUser({ ...user, role: 'viewer', enabled: false, ver: 2, lastLoginAt: '2026-12-21T08:09:10.011Z' });
const u2 = await store.getUserById('u-1');
eq('更新后角色/状态/版本号生效', [u2?.role, u2?.enabled, u2?.ver], ['viewer', false, 2]);
eq('更新后 lastLoginAt 毫秒往返', u2?.lastLoginAt, '2026-12-21T08:09:10.011Z');
eq('不存在的用户名返回 null', await store.getUserByUsername('bob'), null);

await store.deleteUser('u-1');
eq('删除后查不到', await store.getUserById('u-1'), null);

/* 12. 唯一约束：同名用户应被数据库拒绝 */
let dupRejected = false;
await store.insertUser({ ...user, id: 'u-2' });
try {
  await store.insertUser({ ...user, id: 'u-3' });
} catch (e) { dupRejected = (e as { code?: string }).code === 'ER_DUP_ENTRY'; }
check('同名用户被唯一约束拒绝（ER_DUP_ENTRY）', dupRejected);

await store.close();

/* 13. 收尾：删掉测试库，避免污染 */
{
  const c = await createConnection(SERVER);
  await c.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
  await c.end();
}
void env;

const failed = checks.filter(([, ok]) => !ok);
for (const [label, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
console.log(`\n${checks.length - failed.length} PASS / ${failed.length} FAIL  (${checks.length} 项)`);
if (failed.length) process.exit(1);

