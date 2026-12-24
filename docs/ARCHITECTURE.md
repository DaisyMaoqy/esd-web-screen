# 整体规划与架构说明

## 一、对应图一的实施拓扑

```
现场（工作现场 / 现场网闸大屏）                外部（域名服务器 + 数据库 + 本系统）
┌────────────────────────────┐              ┌──────────────────────────────────┐
│ 传感器 / 风机 / 继电器     │  第三方汇聚   │ 第三方数据接口（传感器+风机数据） │
│ 串口服务器 / 采集网关      │ ───────────> │ 第三方数据库（时序/配置）        │
│ 现场网闸大屏               │              │                                  │
└────────────────────────────┘              │  本项目 Docker 双容器            │
                                            │  ┌──────────┐   ┌────────────┐ │
                                            │  │ nginx    │──>│ node API   │ │
                                            │  │ 大屏静态 │   │ REST + SSE │─┼─> 调第三方接口
                                            │  └──────────┘   └────────────┘ │
                                            │  外部网闸大屏 ← 浏览器访问域名   │
                                            └──────────────────────────────────┘
```

- **本系统不做现场采集**：图一左侧现场设备与串口服务器由第三方负责，后端只通过第三方接口（HTTP 拉取或 MQTT 直连）接收数据。
- **实时链路**：`http` 模式按轮询周期拉快照；`mqtt` 模式是推模式——`MqttUpstreamClient` 订阅 `esd/sensor/data`，收到报文即唤醒一轮推送（`Poller.wake()`，窗口内合并），推送间隔由 `CadenceController` 按实测采集节奏自适应（下限 500ms），不再写死 6 秒。
- **采样历史**：第三方 MQTT 只推实时值、不保存历史，因此本系统自己攒一份进 `sensor_history`（每 `HISTORY_PERSIST_INTERVAL_MS` 降采样，默认 5s；保留 `HISTORY_RETENTION_DAYS`，默认 30 天）。`memory` 驱动落在 `DATA_DIR/esd-store.json` 的 `history` 字段。内存侧另保留最近一帧快照与 `TrendBuffer`（默认 14400 点/点位 ≈ 24 小时，供详情曲线，重启重新累计）。
- **数据库用途收敛**：第三方托管的库里只建**本系统自有表** —— `app_user`（用户/角色）、`refresh_token`、`command_audit`、`alarm_event`、`sensor_history`、`acq_*` / `fan_config` / `global_config`；不碰第三方业务数据。
- **工艺参数不落库**：全局阈值、风机控制阈值与继电器、采集链路与点位参数的**唯一权威源**——`http` 模式下是第三方参数接口（`GET/PUT /monitor/params`），`mqtt` 模式下第三方没有参数接口，权威源转为本机 `DATA_DIR/mqtt-params.json`（原子写、重启读回、损坏回落默认种子）。`ParamGateway` 只做短 TTL 读透缓存与异常回退，避免双主源。
- **报文留痕**：`upstream/rawLog.ts` 把收发的原始报文（含 topic/qos/msgType/字节数）按 JSONL 追加到 `DATA_DIR/mqtt-raw.log`，按大小轮转；开发环境默认开、生产默认关（`MQTT_RAW_LOG`），仅用于溯源排查，不参与任何业务计算。

## 二、数据流

1. `Poller`（`http` 模式默认 6s，`mqtt` 模式由报文唤醒，单飞防重叠）→ `UpstreamClient.fetchSnapshot()`（http 并发取 3 个接口路径；mqtt 取内存里最近收到的各 msgType）。
2. `normalizePoints/Readings/Offline` 归一化；`ParamGateway.get()` 读参数（第三方接口或本地 JSON）→ `SnapshotService` 按 `params.global.levels` 判级（若通道配了独立阈值，按 `deviceId` 覆盖）、写告警生命周期（升级立即、降级需跌破 5% 且连续 3 帧）、生成播报条文案。
3. 每轮同时把归一化点位写入 `TrendBuffer`、按间隔落 `sensor_history`；写 `SnapshotStore` 内存快照 → `EventBus` 广播 `snapshot` SSE 事件（首连补发当前快照，15s 心跳，前端 45s 无事件自动重连；积压 256KB 丢帧、1MB 断开重连）。
4. 前端 `useScreenData` 首屏 GET `/snapshot` + SSE 订阅，按功能模块渲染；`PointCard` 用内联 SVG `FanIcon`（三态：运行旋转 / 待机静止 / 故障红闪）表现工况，不依赖位图或 GIF 资源。
5. 控制链路：`FanControl`（仅 admin 渲染按钮）→ `POST /fans/:id/command`（JWT + `requireRole('admin')`）→ `FanService` 校验启用状态/阈值 → 模拟模式只记审计，真实模式 `upstream.sendCommand` 下发第三方（带继电器配置与算定好的 `coilAction`）→ 写 `command_audit` → 乐观更新快照 + 广播 `fan`/`snapshot` → 下一轮轮询以第三方状态校正。
6. 继电器设置链路：配置弹窗 → `POST /fans/:id/relay/test` 只读探测网络通畅 → `PUT /fans/:id/config` 校验 DO 路号唯一 → 必要时先安全停机 → `ParamGateway.write` 写回第三方参数接口并失效缓存，立即生效（无需重启）。
7. 采集链路配置链路：`features/link-config` → `GET/PUT /links`（整份写回第三方，`mqtt` 模式写本机 `DATA_DIR/mqtt-params.json`）→ 独立阈值进入下一轮判级；`POST /links/:linkId/test` 复用只读探测。本系统不直连串口服务器，链路配置只作元数据。**不做「恢复上一版」**：历史版本与回滚交给第三方自己的版本历史。
8. 点位详情链路：点击卡片 → `features/point-detail`（⚡ 实时监测 / 📜 历史回放）→ `GET /points/:id/detail` 取 `TrendBuffer` 最近 120 点趋势与统计（SVG 自绘趋势图，无图表库）；切历史页签 → `GET /points/:id/history` **先查本系统 `sensor_history`**，该窗口无数据再经 `UpstreamClient.fetchHistory()` 转发第三方历史接口；`normalizeHistory` 归一字段、`levelsFor(deviceId)` 按当前阈值重算等级。viewer 与匿名均可查看（属展示界面）。

## 三、工程稳健性约定

- 配置全部来自环境变量，`config/env.ts` 用 zod 启动校验、快速失败；`.env.example` 只放占位值。
- 类型化错误 `AppError` + 全局 `errorHandler`，响应统一 `{code,message,data,requestId}` / `{error:{code,message,requestId,details}}`，不返堆栈。
- 结构化 JSON 日志贯穿 `requestId`，不记录口令/令牌；CORS 显式来源，生产禁通配符。
- **权限分级**：匿名/`viewer` 只读 GET 与 SSE；`admin` 才能写。`requireAuth(store)` 每次回查库中 `enabled/role/ver`，停用/改角色/改密后旧令牌立即失效；JWT 里的 role 仅供前端展示。
- 所有输入在边界用 zod 校验；数据库连接池、幂等迁移 `CREATE TABLE IF NOT EXISTS`；缓存（内存快照）随每轮轮询写后失效。
- 后台任务（Poller）独立定时器、幂等单飞、失败重试（下一 tick）并记录错误，不在请求处理器里跑长任务。
- 健康检查 `/health`、`/ready`；SIGTERM/SIGINT 优雅停机（停轮询 → 关 MQTT 连接 → 刷完报文日志 → 关 SSE → 关 HTTP → 关连接池）。
- 排查留痕：MQTT 原始报文按 JSONL 落 `DATA_DIR/mqtt-raw.log`（含连接/订阅/重连事件），`GET /diagnostics/mqtt-raw` 供管理员读最近 N 条；日志写不动时只丢弃并计数，绝不阻塞采集。
- 前端：401 自动刷新重试一次、4xx 不重试、5xx 最多 3 次、网络失败显示离线提示；访问令牌仅内存，刷新令牌 httpOnly Cookie。

## 四、版面与原型对应关系（图二上半部分）

| 原型模块 | 前端模块 | 数据来源 |
|---|---|---|
| 顶栏（时钟 / 标题 / SYSTEM ONLINE / 🔊 报警声） | `features/header` | `/snapshot.overview` + 本地时钟 + 连接状态 |
| 告警播报条（顶栏下 26px 常驻占位） | `features/alerts` | 取 `/snapshot.points` 中在线且 level>0 的当前告警，按等级排序逐条轮播（每条 3.5s，右侧 x/y 进度，悬停暂停），不再用 fixed 浮层遮挡卡片 |
| 左列「实时概况 + 静电报警统计」（在线传感器/离线/接入点位/在线率 + 两条细条；一/二/三级报警/峰值(V)） | `features/overview` | `/snapshot.overview` 派生 KPI（口径对齐桌面工具 `kpi.js`，`peakV` 取 `TrendBuffer` 近 2 分钟窗口最大 `|V|`） |
| 点位卡片（传感器 + 风机三态 SVG） | `features/point-cards` | `/snapshot.points`；静电压统一按 **V** 显示，正数带 `+`、负数带 `-`、判级按 `|V|`；离线点位显示 `--` 而非旧值 || 点位详情弹窗（新增，参照桌面工具 detail-modal） | `features/point-detail`（`Gauge` / `TrendChart`） | `/points/:id/detail`、`/points/:id/history` |
| 底部「实时点位静电数据」表（只列在线点位；离线由表头「离线 N · 名称」胶囊 + 右侧离线表承载） | `features/realtime-table` | `/snapshot.readings` |
| 底部「点位离线消息」表 | `features/offline-table` | `/snapshot.offlineEvents` |
| 配置弹窗（新增） | `features/config-modal` | `/config`、`/fans/configs`、`/fans/:id/config` |
| 链路配置弹窗（新增） | `features/link-config` | `/links`、`/links/:linkId/test`（无 restore） |
| 用户权限管理弹窗（新增，仅 admin） | `features/users` | `/users` 系列、`/params/state` |
| 顶栏角色入口（新增） | `features/header` | 登录态 role：admin 显示配置/链路/用户管理，viewer 显示只读标识 |

> 原型里的「图例条」已从版面摘除（`features/legend` 组件仍在但未挂载）；`/snapshot.legend` 与 `broadcastText` 字段保留在响应里，供告警播报条与后续复用。

## 五、关键取舍与风险

| 取舍 | 说明 |
|---|---|
| 不引入 Redis / ORM / WebSocket | 单实例大屏 + 6s 轮询足够；SSE 比 WS 轻、穿 Nginx 简单 |
| 采样数据不落第三方库 | 只在自有库落 `sensor_history`（降采样 5s、保留 30 天），不写第三方业务表；实时趋势与左列峰值仍是进程内滚动缓存，不形成第二数据源 |
| 链路配置弹窗固定视口高度 | 头/尾常驻、内容区自滚动，链路标题栏吸顶并常驻「＋ 添加从站」，避免长从站列表遮住按钮而必须缩放网页 |
| 自动联动默认关闭 | 继电器属物理动作，必须显式开启；滞回 + 60s 节流防抖动 |
| 真实继电器默认关闭 | 默认模拟模式只记录不驱动，现场未联调完成前不会误动作设备 |
| 切换继电器配置前安全停机 | 用旧链路先停机再落库，停机失败即阻断保存，避免配置已改设备仍在运行 |
| DO 路号全局唯一 | 一台串口服务器带 4 路 DO，保存时校验同 `host:port:slaveId` 下路号不重复 |
| 闭合/断开帧在后端算定 | `relayFrame.ts` 统一解释「反转开关方向」，第三方网关只执行 `coilAction` |
| 链路配置只作元数据 | 现场设备由第三方汇聚，不新增本地采集进程、不与第三方双写 |
| 链路整份保存，不存本地备份 | 与桌面工具「保存设置」一致；写前拉最新第三方参数，避免覆盖并发修改。不保留「上一版」快照、不做回滚，历史版本交给第三方 |
| 用户角色分级 | viewer 只读、admin 可编辑；前端隐藏入口 + 后端 `requireRole` 双保险，口令 scrypt 不落明文 |
| 工艺参数唯一权威源 | 阈值/继电器/链路点位只走第三方接口，本地库不存；接口异常用缓存并标记 stale，stale 时拒绝写入 |
| `deviceId` 全局唯一 | 与第三方点位 id 对齐，避免通道数据互相覆盖，同时支撑独立阈值 |
| 控制命令乐观更新 | 大屏即时反馈，下一轮第三方数据校正；失败写 rejected 审计且不改状态 |
| 第三方接口字段未定 | 全部映射收敛在 `upstream/http.ts` 的 normalize 函数（含 `normalizeParams` / `normalizeHistory`），契约确认后只改一处 |
| 数据库驱动只有 mysql / memory | `Store` 接口与实现解耦，PostgreSQL 驱动与迁移已移除（第三方确认用 MySQL 8.0），业务层零改动 |
