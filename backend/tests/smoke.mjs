/**
 * 部署后自检：SMOKE_PASSWORD=<管理员口令> npm run smoke
 * 覆盖健康检查、只读接口、鉴权、风机控制、风机配置、SSE 与错误结构。
 */
const BASE = process.env.SMOKE_BASE ?? 'http://127.0.0.1:3000/api/v1';
const PASSWORD = process.env.SMOKE_PASSWORD ?? 'admin123'; // 静态账密模式的固定口令（jwt 模式请用 SMOKE_PASSWORD 覆盖）
const USER = process.env.SMOKE_USER ?? 'admin';
let pass = 0, fail = 0;

async function call(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try { return { status: res.status, json: JSON.parse(text), headers: res.headers }; }
  catch { return { status: res.status, text, headers: res.headers }; }
}
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
}
/** 轮询等待某条件成立（告警滞回需要连续帧，阈值改动不会立刻体现在快照里） */
async function waitFor(pred, timeoutMs = 30000, stepMs = 1500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await pred()) return true;
    await new Promise(r => setTimeout(r, stepMs));
  }
  return false;
}

async function main() {
  console.log(`Smoke against ${BASE}`);
  check('GET /health', (await call('GET', '/health')).status === 200);
  check('GET /ready', (await call('GET', '/ready')).json?.data?.ready === true);
  const snap = await call('GET', '/snapshot');
  check('GET /snapshot 含点位与双表', snap.status === 200 && snap.json?.data?.points?.length > 0 && Array.isArray(snap.json.data.readings));
  check('响应含 requestId', Boolean(snap.json?.requestId));
  check('GET /points', (await call('GET', '/points')).status === 200);
  const ov = await call('GET', '/overview');
  check('GET /overview', ov.status === 200);
  const o = ov.json?.data;
  check('概况含在线/离线/接入点位/在线率/正常率/三级报警/峰值(V)',
    o && ['onlinePoints', 'offlinePoints', 'totalPoints', 'onlineRate', 'normalRate', 'level1', 'level2', 'level3', 'peakV']
      .every(k => typeof o[k] === 'number'));
  check('在线 + 离线 = 接入点位', o?.onlinePoints + o?.offlinePoints === o?.totalPoints);
  check('在线率 = 在线 / 接入点位', Math.abs(o?.onlineRate - (o?.totalPoints ? o.onlinePoints * 100 / o.totalPoints : 0)) < 0.01);
  check('在线点位正常率在 0~100', o?.normalRate >= 0 && o?.normalRate <= 100);
  check('各级报警点位数不超过接入点位', ['level1', 'level2', 'level3'].every(k => o?.[k] >= 0 && o[k] <= o?.totalPoints));
  check('峰值(V) ≥ 当前全场最大 |静电压|',
    o?.peakV >= Math.max(0, ...(snap.json?.data?.points ?? []).filter(p => p.online).map(p => Math.abs(p.fieldV))));
  check('/snapshot.overview 与 /overview 同源', snap.json?.data?.overview?.peakV === o?.peakV);
  check('GET /readings', (await call('GET', '/readings')).status === 200);
  check('GET /offline-events', (await call('GET', '/offline-events')).status === 200);
  check('GET /fans', (await call('GET', '/fans')).status === 200);
  check('GET /fans/configs', (await call('GET', '/fans/configs')).status === 200);
  check('GET /config', (await call('GET', '/config')).status === 200);
  check('GET /events', (await call('GET', '/events')).status === 200);
  const linksDoc = await call('GET', '/links');
  check('GET /links 含链路/从站通道/厂区/版本号',
    linksDoc.status === 200 && Array.isArray(linksDoc.json?.data?.links)
    && Array.isArray(linksDoc.json?.data?.areas) && typeof linksDoc.json?.data?.version === 'number'
    && Array.isArray(linksDoc.json?.data?.links?.[0]?.slaves));
  check('未登录保存链路配置 401', (await call('PUT', '/links', { links: [], areas: [] })).status === 401);
  check('未知路由 404', (await call('GET', '/nope')).status === 404);
  check('越界参数 400', (await call('GET', '/readings?limit=999')).status === 400);

  const pointId = snap.json?.data?.points?.[0]?.id;
  check('未登录控制 401', (await call('POST', `/fans/${pointId}/command`, { command: 'stop' })).status === 401);

  // 点位详情（实时监测 / 历史回放）：普通用户也可查看，属于展示界面
  const detail = await call('GET', `/points/${pointId}/detail`);
  check('GET /points/:id/detail 含点位/趋势/统计/阈值',
    detail.status === 200 && detail.json?.data?.point?.id === pointId
    && Array.isArray(detail.json.data.trend) && typeof detail.json.data.stats?.count === 'number'
    && detail.json.data.levels?.level3 > 0);
  check('实时趋势最多 120 点且字段完整',
    (detail.json?.data?.trend?.length ?? 0) <= 120
    && (detail.json?.data?.trend ?? []).every(p => typeof p.t === 'string' && Number.isFinite(p.v)));
  const hFrom = new Date(Date.now() - 3_600_000).toISOString();
  const hTo = new Date().toISOString();
  const hist = await call('GET', `/points/${pointId}/history?from=${encodeURIComponent(hFrom)}&to=${encodeURIComponent(hTo)}&limit=50`);
  check('GET /points/:id/history 转发第三方历史接口',
    hist.status === 200 && hist.json?.data?.pointId === pointId && Array.isArray(hist.json.data.rows) && hist.json.data.rows.length > 0);
  check('历史采样按当前阈值判级', (hist.json?.data?.rows ?? []).every(r => r.level >= 0 && r.level <= 3));
  check('历史查询时间格式非法 400', (await call('GET', `/points/${pointId}/history?from=bad&to=${encodeURIComponent(hTo)}`)).status === 400);
  check('历史查询起止颠倒 400', (await call('GET', `/points/${pointId}/history?from=${encodeURIComponent(hTo)}&to=${encodeURIComponent(hFrom)}`)).status === 400);
  check('历史查询跨度超三年 400', (await call('GET', `/points/${pointId}/history?from=2020-01-01T00:00:00Z&to=${encodeURIComponent(hTo)}`)).status === 400);
  check('历史 limit 越界 400', (await call('GET', `/points/${pointId}/history?from=${encodeURIComponent(hFrom)}&to=${encodeURIComponent(hTo)}&limit=999999`)).status === 400);
  check('不存在点位的详情 404', (await call('GET', '/points/NO_SUCH_POINT/detail')).status === 404);

  if (PASSWORD) {
    const login = await call('POST', '/auth/login', { username: USER, password: PASSWORD });
    const token = login.json?.data?.accessToken;
    check('登录获取访问令牌', Boolean(token));
    check('刷新令牌为 httpOnly Cookie', (login.headers.get('set-cookie') ?? '').includes('HttpOnly'));
    if (token) {
      // 用专用测试 host + 独立点位，保证脚本可在已有配置上重复运行
      const pts = snap.json?.data?.points ?? [];
      const mainId = pts[2]?.id ?? pointId;
      const otherId = pts[3]?.id ?? pts[1]?.id;
      const base = {
        enabled: true, autoMode: false, startThresholdV: 600, stopThresholdV: 150,
        relay: { enabled: false, host: '', port: 3022, slaveId: 1, doChannel: 1, reverseDirection: false },
      };
      await call('PUT', `/fans/${mainId}/config`, base, token);
      await call('PUT', `/fans/${otherId}/config`, base, token);

      const cmd = await call('POST', `/fans/${mainId}/command`, { command: 'stop' }, token);
      check('风机控制命令（模拟模式只记录不驱动）', cmd.status === 200 && cmd.json?.data?.fanStatus === 'stop' && cmd.json?.data?.simulated === true);
      check('非法命令 400', (await call('POST', `/fans/${mainId}/command`, { command: 'fly' }, token)).status === 400);

      const relay = {
        enabled: true, host: '10.99.99.99', port: 3022, slaveId: 1,
        doChannel: 1, reverseDirection: false,
      };
      const cfg = { ...base, relay };
      check('未登录测试连接 401', (await call('POST', `/fans/${mainId}/relay/test`, { relay })).status === 401);
      const probe = await call('POST', `/fans/${mainId}/relay/test`, { relay }, token);
      check('测试连接（只读探测）', probe.status === 200 && probe.json?.data?.reachable === true);
      check('保存点位风机配置', (await call('PUT', `/fans/${mainId}/config`, cfg, token)).status === 200);
      check('启用真实继电器但缺 IP → 400', (await call('PUT', `/fans/${mainId}/config`, { ...cfg, relay: { ...relay, host: '' } }, token)).status === 400);
      check('DO 路号越界 → 400', (await call('PUT', `/fans/${mainId}/config`, { ...cfg, relay: { ...relay, doChannel: 5 } }, token)).status === 400);
      check('阈值滞回校验 400', (await call('PUT', `/fans/${mainId}/config`, { ...cfg, startThresholdV: 100 }, token)).status === 400);

      if (otherId && otherId !== mainId) {
        check('同串口服务器 DO 路号冲突 → 400',
          (await call('PUT', `/fans/${otherId}/config`, cfg, token)).status === 400);
        check('不同 DO 路号可保存',
          (await call('PUT', `/fans/${otherId}/config`, { ...cfg, relay: { ...relay, doChannel: 2 } }, token)).status === 200);
      }
      check('真实继电器模式下发命令', (await call('POST', `/fans/${mainId}/command`, { command: 'run' }, token)).json?.data?.simulated === false);
      // 切换继电器关键参数且风机运行中 → 旧链路先停机，审计留痕
      check('切换 DO 路号保存成功', (await call('PUT', `/fans/${mainId}/config`, { ...cfg, relay: { ...relay, doChannel: 3 } }, token)).status === 200);
      const audits = (await call('GET', '/fans/commands?limit=100')).json?.data ?? [];
      check('切换前安全停机已写审计', audits.some(a => a.operator === 'system:config-switch' && a.command === 'stop'));
      check('安全停机已同步大屏状态', (await call('GET', '/fans')).json?.data?.find(f => f.pointId === mainId)?.fanStatus === 'stop');

      check('保存全局配置', (await call('PUT', '/config', {
        levels: { level1: 500, level2: 1000, level3: 1500 },
        buzzer: { enabled: true, lv1: true, lv2: true, lv3: true },
      }, token)).status === 200);
      check('控制审计非空', (await call('GET', '/fans/commands')).json?.data?.length >= 1);

      // ---- 采集链路配置：整份保存 / 独立阈值 / 唯一性 / 测试连接 ----
      // 说明：告警判级带滞回（连续 3 帧确认），独立阈值生效要等几帧，见下方 waitFor
      const clone = (o) => JSON.parse(JSON.stringify(o));
      const baseCfg = {
        areas: [{ prefix: 'ZKFL1', name: '中科飞龙2' }],
        links: [{
          linkId: 'L3', host: '192.168.1.233', port: 4001, interval: 1000, timeout: 2000,
          retries: 1, protocol: 'rtu', mock: false, enabled: true,
          slaves: [{ slave: 1, deviceId: 'ESD-01', label: 'ZKFL1M03A', levels: null }],
        }],
      };
      check('整份保存链路配置', (await call('PUT', '/links', baseCfg, token)).status === 200);
      const v1 = (await call('GET', '/links')).json?.data?.version;

      const dup = clone(baseCfg);
      dup.links[0].slaves.push({ slave: 2, deviceId: 'ESD-01', label: 'ZKFL1M03B', levels: null });
      check('通道 ID 重复 → 400', (await call('PUT', '/links', dup, token)).status === 400);
      const badInt = clone(baseCfg); badInt.links[0].interval = 1;
      check('采集间隔越界 → 400', (await call('PUT', '/links', badInt, token)).status === 400);
      const badLv = clone(baseCfg); badLv.links[0].slaves[0].levels = { level1: 300, level2: 100, level3: 200 };
      check('独立阈值顺序错误 → 400', (await call('PUT', '/links', badLv, token)).status === 400);

      // 点位 id 可能是复合主键 `${machineId}:${sensorNumber}`，先取真实 id 再当 deviceId 用
      const ids = ((await call('GET', '/snapshot')).json?.data?.points ?? []).map(p => p.id);
      const p01Id = ids.find(id => String(id).split(':').pop() === 'P01') ?? 'P01';

      const withLevels = clone(baseCfg);
      withLevels.links[0].slaves[0] = { slave: 1, deviceId: p01Id, label: 'ZKFL1M03A', levels: { level1: 50, level2: 100, level3: 150 } };
      check('保存通道独立阈值', (await call('PUT', '/links', withLevels, token)).status === 200);
      const v2 = (await call('GET', '/links')).json?.data?.version;
      check('版本号递增', v2 === v1 + 1);
      // 判级带 5% 滞回 + 连续 3 帧确认：不能立刻断言，按快照轮询等它稳定
      const p01Level = async () => (await call('GET', '/snapshot')).json?.data?.points?.find(p => p.id === p01Id)?.level;
      const upgraded = await waitFor(async () => (await p01Level()) === 3, 45000);
      check('独立阈值覆盖全局判级（等连续帧确认）', upgraded, `level=${await p01Level()}`);

      const probeLink = await call('POST', '/links/L3/test', { link: baseCfg.links[0] }, token);
      check('链路测试连接（只读探测）', probeLink.status === 200 && probeLink.json?.data?.reachable === true);
      const mockLink = { ...baseCfg.links[0], linkId: 'L5', mock: true };
      check('模拟模式测试连接不触网', (await call('POST', '/links/L5/test', { link: mockLink }, token)).json?.data?.mode === 'simulated');
      check('未知链路测试 404', (await call('POST', '/links/NOPE/test', {}, token)).status === 404);

      // ---- 用户权限管理 / 第三方参数源 ----
      const pState = await call('GET', '/params/state');
      check('参数来源诊断（匿名可读）',
        pState.status === 200 && pState.json?.data?.source === 'upstream' && pState.json?.data?.writable === true);
      check('登录返回 admin 角色', login.json?.data?.role === 'admin');
      check('/auth/me 返回 admin 角色', (await call('GET', '/auth/me', undefined, token)).json?.data?.role === 'admin');
      const users0 = await call('GET', '/users', undefined, token);
      check('管理员可查看用户列表', users0.status === 200 && users0.json?.data?.some(u => u.username === USER && u.role === 'admin'));
      check('用户列表不含口令哈希', !JSON.stringify(users0.json?.data ?? '').includes('passwordHash'));

      const gCfg = { levels: { level1: 200, level2: 600, level3: 1300 }, buzzer: { enabled: false, lv1: true, lv2: true, lv3: true } };
      const vBefore = (await call('GET', '/params/state')).json?.data?.version;
      check('管理员编辑配置写回第三方', (await call('PUT', '/config', gCfg, token)).status === 200);
      const vAfter = (await call('GET', '/params/state')).json?.data?.version;
      check('第三方参数版本号递增', vAfter === vBefore + 1, `${vBefore}→${vAfter}`);

      // 幂等：先清理上次遗留的同名测试用户（jwt 模式才允许增删账号）
      const authStatic = (await call('GET', '/ready')).json?.data?.authMode === 'static';
      let viewerId = null;
      if (authStatic) {
        check('静态账密模式：账号列表固定为 admin/viewer', (users0.json?.data ?? []).length === 2);
        check('静态账密模式：新增账号被拒 409',
          (await call('POST', '/users', { username: 'smoke_v2', password: 'Viewer@2026', role: 'viewer' }, token)).status === 409);
        check('静态账密模式：重置口令被拒 409',
          (await call('PUT', '/users/static-viewer/password', { password: 'Viewer@2027' }, token)).status === 409);
      } else {
        const old = users0.json?.data?.find(u => u.username === 'smoke_viewer');
        if (old) await call('DELETE', `/users/${old.id}`, undefined, token);
        const created = await call('POST', '/users', { username: 'smoke_viewer', password: 'Viewer@2026', role: 'viewer' }, token);
        check('创建普通用户（viewer）', created.status === 200 && created.json?.data?.role === 'viewer');
        check('重复用户名 409', (await call('POST', '/users', { username: 'smoke_viewer', password: 'Viewer@2026', role: 'viewer' }, token)).status === 409);
        check('口令过短 400', (await call('POST', '/users', { username: 'smoke_v2', password: '123', role: 'viewer' }, token)).status === 400);
        viewerId = created.json?.data?.id;
      }
      const viewerCred = authStatic
        ? { username: 'viewer', password: 'viewer123' }
        : { username: 'smoke_viewer', password: 'Viewer@2026' };
      const vLogin = await call('POST', '/auth/login', viewerCred);
      const vToken = vLogin.json?.data?.accessToken;
      check('普通用户登录返回 viewer 角色', Boolean(vToken) && vLogin.json?.data?.role === 'viewer');
      if (vToken) {
        check('viewer 可读展示数据', (await call('GET', '/snapshot', undefined, vToken)).status === 200);
        check('viewer 可查看点位详情', (await call('GET', `/points/${pointId}/detail`, undefined, vToken)).status === 200);
        check('viewer 可查看历史回放', (await call('GET', `/points/${pointId}/history?from=${encodeURIComponent(hFrom)}&to=${encodeURIComponent(hTo)}&limit=20`, undefined, vToken)).status === 200);
        check('viewer 保存全局配置 403', (await call('PUT', '/config', gCfg, vToken)).status === 403);
        check('viewer 保存链路配置 403', (await call('PUT', '/links', baseCfg, vToken)).status === 403);
        check('viewer 保存风机配置 403', (await call('PUT', `/fans/${mainId}/config`, base, vToken)).status === 403);
        check('viewer 控制风机 403', (await call('POST', `/fans/${mainId}/command`, { command: 'run' }, vToken)).status === 403);
        check('viewer 测试连接 403', (await call('POST', `/fans/${mainId}/relay/test`, {}, vToken)).status === 403);
        check('viewer 查看用户列表 403', (await call('GET', '/users', undefined, vToken)).status === 403);
      }
      if (!authStatic) {
        check('管理员可停用用户', (await call('PATCH', `/users/${viewerId}`, { enabled: false }, token)).status === 200);
        check('停用后旧令牌立即失效 401', (await call('GET', '/auth/me', undefined, vToken)).status === 401);
        check('管理员可重置密码', (await call('PUT', `/users/${viewerId}/password`, { password: 'Viewer@2027' }, token)).status === 200);
        const selfId = users0.json?.data?.find(u => u.username === USER)?.id;
        check('不能删除当前登录账号 400', (await call('DELETE', `/users/${selfId}`, undefined, token)).status === 400);
        check('管理员可删除用户', (await call('DELETE', `/users/${viewerId}`, undefined, token)).status === 200);
      } else {
        check('静态账密模式：停用账号被拒 409',
          (await call('PATCH', '/users/static-admin', { enabled: false }, token)).status === 409);
        check('静态账密模式：viewer 令牌在 viewer 权限下仍可用 200',
          (await call('GET', '/snapshot', undefined, vToken)).status === 200);
      }
    }
  } else {
    console.log('  SKIP  鉴权/写入用例（未设置 SMOKE_PASSWORD）');
  }

  // 闭合帧/断开帧语义：常开触点 开→close 关→open；常闭触点（反转）开→open 关→close
  try {
    const { coilAction } = await import('../dist/upstream/relayFrame.js');
    const c = (reverseDirection) => ({ reverseDirection });
    const okFrame =
      coilAction('run', c(false)) === 'close' &&
      coilAction('stop', c(false)) === 'open' &&
      coilAction('run', c(true)) === 'open' &&
      coilAction('stop', c(true)) === 'close';
    check('反转开关方向→闭合/断开帧语义', okFrame);
  } catch (e) { check('反转开关方向→闭合/断开帧语义', false, String(e)); }

  try {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 2500).unref?.();
    const res = await fetch(BASE + '/stream', { signal: ctrl.signal });
    const reader = res.body.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value);
    ctrl.abort();
    check('SSE /stream 首帧', res.headers.get('content-type')?.includes('text/event-stream') && chunk.includes('event:'));
  } catch (e) { check('SSE /stream 首帧', false, String(e)); }

  console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
