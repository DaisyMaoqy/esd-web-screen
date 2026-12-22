# REST 接口规范与第三方接口契约

Base：`/api/v1`。成功响应 `{ "code":0, "message":"ok", "data":..., "requestId":"..." }`；
失败响应 `{ "error": { "code":"...", "message":"...", "requestId":"...", "details":... } }`，HTTP 状态码表达语义。
**权限分级**：匿名与 `viewer` 只能访问只读接口（GET / SSE），`admin` 才能调用写接口与用户管理。
写操作需 `Authorization: Bearer <accessToken>`；后端以库中最新角色为准校验，浏览器隐藏入口不构成安全边界。

## 一、端点清单

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/health` | 否 | 存活检查 |
| GET | `/ready` | 否 | 就绪检查（数据库 + 首帧快照） |
| GET | `/snapshot` | 否 | 大屏全量快照（点位/概况/双表/图例/播报） |
| GET | `/points` | 否 | 点位列表 |
| GET | `/points/:id` | 否 | 单点位当前快照 |
| GET | `/points/:id/detail` | 否 | 点位详情「实时监测」：当前值 + 最近 120 点趋势 + 缓存窗口统计 + 生效阈值 |
| GET | `/points/:id/history?from=&to=&limit=` | 否 | 点位详情「历史回放」：转发第三方历史接口（ISO 时间，跨度 ≤ 3 年，limit ≤ 5000） |
| GET | `/overview` | 否 | 实况概况 |
| GET | `/readings?limit=12` | 否 | 实时点位静电数据（最近 12 条） |
| GET | `/offline-events?limit=12` | 否 | 实时点位离线消息 |
| GET | `/fans` | 否 | 风机状态列表 |
| GET | `/fans/configs` | 否 | 点位风机配置（未配置点位给默认值） |
| GET | `/fans/commands?limit=20` | 否 | 控制命令审计 |
| GET | `/fans/:id/config` | 否 | 单点位风机配置 |
| PUT | `/fans/:id/config` | **admin** | 保存开关/阈值/继电器设置；切换前自动安全停机 |
| POST | `/fans/:id/relay/test` | **admin** | 「测试连接」只读探测，请求体可选 `{relay}` 草稿 |
| GET | `/links` | 否 | 采集链路配置（链路 + 从站通道 + 厂区 + 版本号） |
| PUT | `/links` | **admin** | 整份保存链路配置，自动留存上一版并立即重算快照 |
| POST | `/links/:linkId/test` | **admin** | 链路「测试连接」只读探测，请求体可选 `{link}` 草稿 |
| POST | `/fans/:id/command` | **admin** | 控制风机 `{ "command":"run" \| "stop" }` |
| GET | `/config` | 否 | 全局阈值 + 声音提醒 |
| PUT | `/config` | **admin** | 修改全局配置，立即重算快照 |
| GET | `/events?pointId=&area=&level=&status=&limit=&offset=` | 否 | 告警事件（分页/筛选） |
| GET | `/stream` | 否 | SSE 实时通道 |
| POST | `/auth/login` | 否 | 登录，返回 accessToken，refresh 走 httpOnly Cookie |
| POST | `/auth/refresh` | Cookie | 轮换刷新令牌并返回新 accessToken |
| POST | `/auth/logout` | Cookie | 吊销刷新令牌 |
| GET | `/auth/me` | 已登录 | 当前登录者 `{userId,username,role}` |
| GET | `/params/state` | 否 | 工艺参数来源诊断（第三方接口/缓存/只读） |
| GET | `/users` | **admin** | 用户列表（不含口令哈希） |
| GET | `/diagnostics/mqtt-raw?lines=200` | **admin** | MQTT 原始报文日志尾部（溯源排查，读 `$DATA_DIR/mqtt-raw.log`） |
| POST | `/users` | **admin** | 新增用户 `{username,password,role}` |
| PATCH | `/users/:id` | **admin** | 修改角色/启停 `{role?,enabled?}` |
| PUT | `/users/:id/password` | **admin** | 重置密码 `{password}`（旧令牌立即失效） |
| DELETE | `/users/:id` | **admin** | 删除用户 |

## 二、核心数据结构

```jsonc
// GET /snapshot → data
{
  "ts": "2026-12-17T06:31:08.128Z",
  "overview": { "onlinePoints":6, "offlinePoints":0, "totalPoints":6, "onlineRate":100, "normalRate":83.33, "level1":1, "level2":0, "level3":0, "peakV":2010, "pending":15, "refreshSeconds":6, "networkStatus":"监测网络运行正常" },
  "points": [{
    "id":"P01", "code":"SENSOR · FAN 01", "area":"CELL", "name":"IN_CV",
    "fieldV":-176.2, "level":0, "levelLabel":"无",
    "fanStatus":"run", "fanLabel":"运行", "online":true,
    "temperature":28.2, "humidity":52.9, "updatedAt":"..."
  }],
  "readings":[{ "id":"...", "area":"CELL", "point":"IN_CV", "valueV":-176.2, "level":0, "temperature":"28.2℃", "humidity":"52.9%", "time":"14:38:39" }],
  "offlineEvents":[{ "id":"...", "area":"ARRAY", "point":"AK_OUT", "status":"离线", "time":"14:39:09" }],
  "legend": { "level1":500, "level2":1000, "level3":1500 },
  "broadcastText":"实时播报：…"
}
```

**静电压单位与正负规则**（全站一致，参照桌面工具 `detail.js` / `ticker.js` 与点位卡片 `-204V` 实物）：`fieldV` / `valueV` / 趋势 `v` / 历史 `v` 的单位均为 **V**（第三方需自行完成 kV→V 换算）；显示时正数带 `+`、负数保留 `-`、0 不带符号；报警等级一律按 `|V|` 与阈值比较，正负号只表示极性。峰值(V) 为绝对值统计，显示千分位、不带符号。

**`overview` 派生指标口径**（与桌面工具 `kpi.js` 一致，由本轮第三方快照点位 + 进程内趋势缓存实时计算，不落库）：

| 字段 | 口径 |
|---|---|
| `onlinePoints` / `offlinePoints` / `totalPoints` | 在线传感器 / 离线 / 接入点位（配置总数） |
| `onlineRate` | 在线 / 接入点位 × 100（%） |
| `normalRate` | 在线且 `level=0` 的点位 / 在线点位 × 100（%） |
| `level1` / `level2` / `level3` | 当前各级报警点位数 |
| `peakV` | 近 2 分钟滚动窗口内全场最大 `|V|`，窗口为空时保底取当前瞬时值 |

```jsonc
// PUT /fans/:id/config 请求体（配置弹窗「点位风机配置 → 继电器设置」）
// 字段对齐已连通设备：串口服务器 IP / 3022 / Modbus 从站 / DO 路号 1~4 / 反转开关方向
{
  "enabled": true,               // 点位风机开关；false 时拒绝一切控制命令
  "autoMode": false,             // 阈值自动联动（默认关闭）
  "startThresholdV": 500,       // 启动阈值（V，绝对值）
  "stopThresholdV": 200,        // 停止阈值，必须小于启动阈值（滞回）
  "relay": {
    "enabled": true,            // 启用真实继电器；false = 模拟模式（只记录不驱动）
    "host": "192.168.1.233",   // 串口服务器（如 SLK-S508R）IP；启用真实继电器时必填
    "port": 3022,               // 开关量 IO 端口
    "slaveId": 1,               // Modbus 从站地址
    "doChannel": 1,             // 风机接在第几路继电器输出（1~4）
    "reverseDirection": false   // 常闭触点时勾选：点「开」发断开帧、点「关」发闭合帧
  }
}
```

```jsonc
// POST /fans/:id/relay/test → data（不写审计、不改状态、不下发控制帧）
{ "reachable": true, "message": "串口服务器网络通畅", "latencyMs": 32, "mode": "real" }
```

**继电器相关业务规则**

1. `relay.enabled=false`（默认）：控制命令只写 `command_audit` 并更新大屏，不调用第三方驱动接口，用于联调/演示安全降级。
2. 同一 `host:port:slaveId` 下 `doChannel` 不可被两个点位占用（400），防止两风机互抢一路 DO。
3. 保存时若继电器关键参数发生变化、且原配置为真实模式且风机正在运行，后端用**旧链路**先下发一次停机并写审计；停机失败则阻断保存（配置不落库）。
4. `coilAction` 由后端按 `command + reverseDirection` 算定后随命令下发，第三方网关无需解释「反转开关方向」：常开触点 开→`close`、关→`open`；反转时 开→`open`、关→`close`。

### 用户与权限数据结构

```jsonc
// POST /auth/login → data
{ "accessToken":"...", "expiresIn":900, "username":"admin", "role":"admin" }

// GET /users → data[]
{ "id":"uuid", "username":"operator1", "role":"viewer", "enabled":true,
  "ver":1, "createdAt":"...", "lastLoginAt":null }   // passwordHash 永不出库

// GET /params/state → data
{ "source":"upstream", "fetchedAt":"...", "stale":false, "writable":true,
  "upstreamName":"http", "version":3, "updatedAt":"..." }
```

角色说明：`viewer` 只读展示界面；`admin` 可编辑配置、控制风机、管理用户。口令用 scrypt+随机盐存储；
`ver` 为权限版本号，改角色/启停/改密后旧 access token 立即 401（服务端每次写请求回查库中用户状态）。
首次启动由 `ADMIN_USER/ADMIN_PASSWORD` 播种管理员，之后账号一律由 `/users` 维护。
禁止删除/停用/降级当前登录账号，且系统必须保留至少一名启用管理员。

### 点位详情数据结构

```jsonc
// GET /points/:id/detail → data（实时监测页签）
{ "point": { "id":"P01", "code":"SENSOR · FAN 01", "area":"CELL", "name":"IN_CV",
             "fieldV":-176.2, "level":0, "levelLabel":"无", "fanStatus":"run", "fanLabel":"运行",
             "online":true, "temperature":28.2, "humidity":52.9, "updatedAt":"..." },
  "trend": [ { "t":"...", "v":-176.2, "temperature":28.2, "humidity":52.9, "level":0 } ], // 最近 120 点
  "stats": { "count":14400, "max":362.0, "min":-277.0, "avg":12.4,
             "maxLevel":2, "windowHours":24, "since":"..." },
  "trendSeconds":720, "levels": { "level1":200, "level2":600, "level3":1300 },
  "source":"upstream-snapshot" }

// GET /points/:id/history?from=&to=&limit= → data（历史回放页签）
{ "pointId":"P01", "rows":[ { "t":"...", "v":823.7, "level":2,
                              "temperature":27.8, "humidity":51.0 } ],
  "total":50, "truncated":false, "from":"...", "to":"...", "source":"upstream" }
```

口径说明：`trend`/`stats` 来自**第三方快照**在进程内的滚动缓存（`TrendBuffer`，默认 14400 点/点位 ≈ 24 小时，不落库、重启重新累计），不是第二个数据源；`history` 的唯一权威源是第三方历史接口，本系统只做字段归一、上限截断与按当前阈值判级（`level` 无需第三方返回）。通道独立阈值优先于全局阈值（`levelsFor(deviceId)`）。

## 三、采集链路配置（`GET/PUT /links`）

字段与桌面工具 `ESD-CONFIG/screen-config.json` 兼容。默认种子已收敛为**单链路 L1 / 6 个从站通道 / 5 个厂区**，通道 `deviceId` 与大屏展示的点位 id（`P01..P06`）一致，使「链路配置」弹窗与大屏所见对齐；现场接入真实串口服务器时在此补充链路。

```jsonc
// PUT /links 请求体（配置弹窗「保存设置」整份提交）
{
  "areas": [{ "prefix": "ZKFL1", "name": "中科飞龙2" }, { "prefix": "CELL-", "name": "CELL" }],
  "links": [{
    "linkId": "L3", "host": "192.168.1.233", "port": 4001,
    "interval": 1000, "timeout": 2000, "retries": 1, "protocol": "rtu",
    "mock": false, "enabled": true,
    "slaves": [{
      "slave": 1,                 // Modbus 从站地址 1~247，链路内唯一
      "deviceId": "ESD-01",      // 通道 ID，全局唯一，与第三方点位 id 对齐
      "label": "ZKFL1M03A",      // 点位名称 = 厂区编码 + 设备名，最长 32
      "levels": null             // 独立阈值 {level1,level2,level3}；null = 用全局阈值
    }]
  }]
}
// GET /links 响应额外带 { version, updatedAt }
```

**链路参数取值域**（zod 边界校验，与桌面工具一致）：`port` 1~65535（默认 4001）、`interval` 200~600000ms（默认 1000）、`timeout` 2000~60000ms（默认 2000）、`retries` 0~10、`slave` 1~247、`protocol` rtu/tcp。

**业务规则**

1. 链路标识、厂区编码唯一；`deviceId` **跨链路全局唯一**（重复会导致数据互相覆盖，返回 400）；同一链路内从站地址唯一。
2. `levels` 非 null 时须满足 `0 < level1 < level2 < level3 ≤ 3000`；`SnapshotService` 按 `deviceId` 用独立阈值覆盖全局阈值判级（对应桌面工具 `levelsFor(deviceId)`），保存后立刻重算快照。
3. `mock=true` 的链路隐藏「测试连接」，调用时只做参数检查、不触碰网络设备。
4. 整份参数**写回第三方接口**（`ParamGateway.write`，写前拉最新避免覆盖并发修改）。本系统不保留本地「上一版」快照，也不提供回滚接口：历史版本与回滚统一走第三方参数接口自己的版本历史。
5. 本系统**不直连串口服务器**：链路配置是元数据，用于点位归属、独立阈值判级与点位映射；连通性探测复用第三方只读接口 `UPSTREAM_RELAY_TEST_PATH`。

## 四、校验与错误码

| HTTP | code | 触发 |
|---|---|---|
| 400 | `BAD_REQUEST` | zod 边界校验失败、阈值顺序错误、滞回不满足、启用真实继电器缺 IP、DO 路号越界或冲突、链路标识/厂区编码/通道 ID/从站地址重复 |
| 401 | `UNAUTHORIZED` | 未登录/令牌失效/刷新令牌失效/账号被停用或改密 |
| 403 | `FORBIDDEN` | `viewer` 调用写接口或用户管理；`UPSTREAM_PARAMS_WRITE=readonly` 时编辑配置 |
| 404 | `NOT_FOUND` | 点位、链路或路由不存在 |
| 409 | `CONFLICT` | 点位风机已停用、第三方拒绝控制命令、切换继电器配置前安全停机被拒、用户名重复、不允许删除/降级最后一名管理员 |
| 429 | `RATE_LIMITED` | 触发限流 |
| 502 | `UPSTREAM_ERROR` | 第三方控制/数据接口不可达 |
| 500 | `INTERNAL_ERROR` | 未知内部错误（只给通用文案，堆栈只进日志） |

## 五、SSE `/stream`

首连返回 `event: connected`，随后补发一帧 `event: snapshot`；之后按轮询周期推送：

| event | data | 用途 |
|---|---|---|
| `snapshot` | 完整 ScreenSnapshot | 大屏整体刷新 |
| `fan` | `{pointId, fanStatus}` | 控制命令即时反馈 |
| `alarm` | `{pointId, level, valueV}` | 告警触发播报 |
| `upstream_error` | `{message, ts}` | 数据源暂不可用，显示最近一次快照 |

`: ping` 心跳每 15s；前端 45s 无事件主动重连，浏览器 `EventSource` 也自带重连。

## 六、第三方接口契约（待最终确认）

所有 URL/令牌由 `UPSTREAM_*` 环境变量配置，请求头 `Authorization: Bearer <UPSTREAM_TOKEN>`，超时 `UPSTREAM_TIMEOUT_MS`。

| 用途 | 方法 | 默认路径 | 响应 |
|---|---|---|---|
| 点位快照 | GET | `/monitor/snapshot` | `{points:[{id,code,area,name,fieldV(V),fanStatus,online,temperature,humidity,updatedAt}], overview:{pending,networkStatus}}`；左列 KPI 由本系统按 `overview` 派生口径实时计算，无需第三方提供 |
| 实时数据 | GET | `/monitor/readings?limit=12` | `{readings:[{id,area,point,valueV,temperature,humidity,time}]}` 或数组 |
| 离线消息 | GET | `/monitor/offline?limit=12` | `{offlineEvents:[{id,area,point,status,time}]}` 或数组 |
| 点位历史回放 | GET | `/monitor/history?pointId=&from=&to=&limit=` | `{rows:[{t,v,temperature,humidity}]}` 或数组；`v` 单位 V（第三方需完成 kV→V 换算，本系统不再乘 1000），`level` 由本服务按当前阈值重算 |
| 风机控制 | POST | `/fans/{id}/command` | 请求 `{command, relay, coilAction, ts}`，响应 `{accepted, message}` |
| 测试连接 | POST | `/relay/test` | 请求 `{relay}`，响应 `{reachable, message}`；**只读，禁止下发控制帧** |
| 工艺参数读取 | GET | `/monitor/params` | `{global:{levels,buzzer}, fans:[FanConfig], links:[AcqLink], areas:[AreaOption], version, updatedAt}` |
| 工艺参数写回 | PUT | `/monitor/params` | 请求体为同一份参数文档，响应 `{accepted, message}`；管理员编辑配置时调用 |

**工艺参数权威源**：全局阈值、风机控制阈值/继电器、采集链路与点位参数一律通过 `GET/PUT {UPSTREAM_PARAMS_PATH}` 获取/写回，本系统数据库**不存**这些参数（`ParamGateway` 只做短 TTL 读透缓存与异常回退）。第三方仅提供读接口时设 `UPSTREAM_PARAMS_WRITE=readonly`，所有配置编辑返回 403 明确提示；`GET /params/state` 可查来源、`stale`、可写状态与版本。
字段命名不一致时只改 `backend/src/upstream/http.ts` 的 `normalizePoints` / `normalizeReadings` / `normalizeOffline` / `normalizeHistory` / `normalizeParams`（已兼容 `voltage/value/deviceId/fan_state/factory/rows/samples/timestamp` 等常见别名），业务层无需改动。
历史接口不可用时 `GET /points/:id/history` 返回 502 `UPSTREAM_ERROR` 并说明原因；`UPSTREAM_MODE=mock` 由 `MockUpstreamClient.fetchHistory()` 按时间范围确定性生成模拟采样，供本地演示。
命令体的闭合/断开帧语义集中在 `backend/src/upstream/relayFrame.ts` 的 `coilAction()`。
`UPSTREAM_MODE=mock` 使用内置 6 组模拟点位（与原型一致），无需第三方环境即可完整演示控制链路；此时「测试连接」只做参数完整性检查，不触碰网络设备。
