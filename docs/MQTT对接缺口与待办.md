# 第三方 MQTT 对接缺口与待办

> **用途**：可直接转发给第三方（中科飞龙/供方）的一份跟踪清单。左列是我们缺的接口/口径，右列是它卡住的大屏功能，拿到答复后我这边只改对应落点，不动业务层。
> **生成日期**：2026-12-21 ｜ 对应方案：`docs/第三方MQTT融合实施方案.md` ｜ 分支 `release/2026-12`
> **当前进度**：阶段 0（连通性）已测、阶段 1（读数据链路）已完成并自检通过、阶段 2（风机控制）**协议已由我方自定为 v1 并实现（17/17 通过）**、阶段 3 部分落地（参数已落 `DATA_DIR`）
> **2026-12-22 增量**：采集节奏自适应（实测 127 ms / push 500 ms）+ 点位主键升级 `${machineId}:${sensorNumber}`（多台采集程序可共存，参数文件已自动迁移）+ 告警滞回（5% / 连续 3 帧）+ SSE 背压保护（256 KB 丢帧 / 1 MB 断开重连）。详见 `docs/采集节奏与推送方案-v1.md` 第 6 节；`npm run test:alarm` 9 项、`npm run test:sse` 7 项、`npm run test:mqtt` 23 项全绿
> **2026-12-22 晚间增量**：① 采样历史落库（A2/D2 状态更新）；② **取消「恢复上一版」**——参数整份保存、不存本地快照，回滚走第三方版本历史（A3 状态更新）；③ 新增 **MQTT 原始报文留痕** `DATA_DIR/mqtt-raw.log` + 管理员接口 `GET /api/v1/diagnostics/mqtt-raw`（现场追溯用，默认生产不写）；④ 移除 PostgreSQL 驱动，只留 mysql/memory；⑤ 离线态统一呈现（卡片/实时表/链路配置）、告警改顶栏下播报条、实时表只留在线上点位
> **交付形态（已定）**：前端我方打包交付、后端交源码给北京侧、上线前改参数（见 D 与 F 节）
> **2026-12-23 增量**：第三方 MQTT 报文没有每传感器三级阈值；新增**我方上位机上报约定** `docs/上位机报警阈值上报协议-v1.md`（`sensorConfigRet`/`SensorData` 带 `alarmLevels:{level1,level2,level3}`），大屏已兼容解析并接入判级（优先级：上位机上报 > 链路通道独立阈值 > 全局阈值），第三方不发该字段时行为不变
> **2026-12-23 联动字段增量**：`analogIoBindingsRet` 已额外接收并在实时拓扑/风机配置只读弹窗展示 `stopThreshold`、`thresholdMode`、`thresholdSource`、`slaveId`、`invertLogic/reverseDirection`、`connectTimeoutMs`、`reconnectMs`；桌面端当前按约 1Hz 硬件轮询发布 `AnalogIoState`。单风机场景下，桌面端同时在 `devices[]` 设备级镜像当前通道的 `threshold/stopThreshold/thresholdMode/thresholdSource/thresholdChannel`，大屏按“绑定级字段 → 活动 DO 通道对应的设备级字段”解析；多 DO 通道仍以各自 `bindings[]` 为准。MQTT 连接成功及传感器/报警/风机/继电器配置保存后，桌面端还会主动推送两份配置快照。`unitId` 仅在 `lineId` 为空时作为区域兜底，`subUnitId/svid/dvid` 当前没有页面或业务规则消费，桌面设置页已隐藏，但仍随兼容报文保留
> **2026-12-24 增量**：补齐三项代码遗留——① 趋势缓冲窗口时长改按点位实际帧间隔推算（不再写死 24h，空缓冲回落容量×基准周期）；② 离线判定按采集程序（machineId）独立超时 `max(5×该机间隔, 全局基线)`，不再全局固定 30s；③ MemoryStore 告警分页 `offset` 补默认 0。离线点位 3 个月保留策略仍挂待办（D8），demo 阶段不实现
> **2026-12-30 增量**：在线状态机加固——① 在线数据帧（`stat` ∈ {3,5,6}）自愈纠正历史 `SensorStat` 锁存的离线态，上游恢复后不必补发在线 `SensorStat` 即可回在线；② 在线判定三处（快照/诊断/拓扑）统一收敛到同一 `isOnline` 口径，避免新增离线来源时只改一处；③ 离线超时按采集程序缓存，去掉逐点位重复聚合；④ 陈旧/别名点位超 30 分钟无报文且不在配置清单内则回收内存（配置清单内点位离线也保留展示）。新增待办见 D9、D10

状态说明：`⛔ 阻塞` = 不做就无法上线；`⚠️ 待确认` = 能先跑但结果可能不准；`✅ 已具备` = 无需再要。

---

## A. 必须补齐（阻塞功能）

| 编号 | 缺什么 | 卡住的大屏功能 | 具体需要对方给 | 我方落点 | 现状兜底 |
| --- | --- | --- | --- | --- | --- |
| ~~**A1**~~ ✅ | ~~**DO 写命令**~~ | ① 点位卡片「风机控制」按钮；② 超阈值自动开风机；③ 控制审计；④ 「下命令 → DO 回传 → 大屏显示运行」闭环 | **2026-12-21 改为我方自定协议**：贵方协议没有写 DO，我们不猜也不等 —— 已按贵方现有风格写定 v1（请求 `analogIoWrite` / 回执 `analogIoWriteRet`，沿用 `msgType`+`machineId`+`requestId`+`success`/`error`）。**需要对方做的只剩：网关侧实现该命令的接收端**（照 `docs/风机DO写命令协议-v1.md` 第六节），若贵方要用自己的 `msgType` 或错误码，告知后我方改环境变量即可，不改代码 | `mqtt.ts` → `sendCommand()` / `publishAndWaitAck()`；`MQTT_CMD_WRITE_MSGTYPE`、`MQTT_CMD_WRITE_ACK_MSGTYPE`、`MQTT_COMMAND_TIMEOUT_MS`（默认 3000ms） | 已实现并自检 **17/17**（正常回执 / 网关拒绝 / `requestId` 不匹配 / 完全不回 / 正反向接线换算 / 断链与缺 IP）。网关未实现时按超时**报错**，不假装成功；风机真值始终以 `AnalogIoState` 读回为准 |
| **A2** ✅ | ~~**历史数据可查**~~ | 点位详情「历史回放」的时间轴拖动与自动播放、历史区间统计、事后追查告警 | **2026-12-22 我方先自解**：本系统自己落 `sensor_history`（`HISTORY_PERSIST_INTERVAL_MS` 默认 5s 降采样、`HISTORY_RETENTION_DAYS` 默认 30 天），历史回放**先查本库**，该窗口无数据才回退第三方接口。**仍可提**：贵方若有历史查询接口（HTTP 或 `xxxGet/xxxRet`），给出 URL/鉴权/字段/最细粒度/最长跨度，我方把 `fetchHistory` 数据源切过去即可，前端零改动 | `mqtt.ts` → `fetchHistory()`；`PointDetailModal` 历史页 | 已落库（memory 驱动落 `DATA_DIR/esd-store.json` 的 `history`）；进程内环形缓冲仍作兜底（`MQTT_HISTORY_MAX`，默认 5000 点/点位） |
| **A3** ⛔ | **工艺参数的权威源**（阈值 200/600/1300 之类到底谁说了算） | 「配置」弹窗改全局阈值、「链路配置」改点位/独立阈值、风机继电器阈值 | 三选一并给格式：① 设备侧有参数读/写消息类型（给 msgType + payload + 返回样例）；② 第三方提供 HTTP 参数接口；③ 明确"参数只在大屏侧维护，不回写设备" | `ParamGateway` + `mqtt.ts` → `fetchParams/saveParams` | **已按你的决定落到本机 `DATA_DIR/mqtt-params.json`**：原子写、重启读回、文件损坏回落默认种子；改阈值即时生效。**不做「恢复上一版」**——历史版本与回滚交给第三方自己的版本历史 |
| ~~**A4**~~ ✅ | ~~**数据库改为 MySQL**~~ | — | **2026-12-21 已确认并落地**：用途=存大屏自有元数据、版本=8.0、账号有建表权限。`MysqlStore`（`backend/src/db/mysql.ts`）+ 三份 `*.mysql.sql` 已完成，54 项自检全绿；容器内实测自动建库、播种用户、告警落库、登录均通过。**连接串由我方在部署时定**（`mysql://esd_screen:<口令>@<MySQL主机>:3306/esd_screen`），对第三方只剩两件事：放通 3306 端口、提供可建库/建表的账号权限 |

---

## B. 需要口径确认（不阻塞开发，但结果可能不准）

| 编号 | 待确认 | 影响 | 我方现状（可一键切换） |
| --- | --- | --- | --- |
| **B1** ⚠️ | `elec` / `elecO` / `field` 三者含义与**单位**（样例里 `elecStrUnit` 是 `12.5 kV`，我们阈值按 V 判级） | 判级全错、峰值统计失真、风机联动误触发 | `MQTT_VOLTAGE_FIELD`（默认 `elec`）+ `MQTT_VOLTAGE_SCALE`（kV 上报填 1000），改环境变量即可，不用改码 |
| **B2** ⚠️ | 分区口径：`lineId` / `unitId` / `subUnitId` 怎么映射到大屏的厂区（CELL / ARRAY / CF / RSC） | 点位卡片左上角分区、离线消息表、按厂区筛选 | 当前实现为 `lineId → unitId → 其他`；`subUnitId` 已存入传感器元信息但未参与分区/展示，`svid/dvid` 暂未解析。若后续确认子单元或 SV/DV 是必要业务维度，再补映射和界面 |
| **B3** ⚠️ | 一台大屏是否需要接**多台设备**（多个 `machineId`），以及是否要按 `machineId` 分屏/分厂区 | 订阅是否改为 `esd/sensor/data/+` 并按 `machineId` 分流聚合 | 当前只处理单 `machineId`（`MQTT_MACHINE_ID=machine-001`） |
| **B4** ⚠️ | 告警等级以谁为准：设备上报的 `alarmLevel`，还是大屏自己按阈值判？ | 卡片颜色、告警记录、统计数字三处必须同源，否则会互相矛盾 | 统一由大屏按阈值重算（单一判级口径），忽略 `alarmLevel`；**每传感器三级阈值**已改为由**我方上位机**上报 `alarmLevels`（见 `docs/上位机报警阈值上报协议-v1.md`），大屏优先级：上报阈值 > 链路独立阈值 > 全局阈值 |
| **B5** ⚠️ | 时间基准：`datetime` 带 `+08:00`，设备时钟是否 NTP 同步、允许漂移多少 | 趋势曲线时间轴、历史区间筛选、离线事件排序 | 用报文 `datetime`，解析失败回落服务器时间 |
| **B6** ⚠️ | Broker 正式地址 / 账号 / ACL / QoS / retain / 遗嘱消息 / 是否 TLS | 连通性与安全 | **地址已给（2026-12-21）：`182.48.106.18:11883`，本机实测 TCP 通、匿名连接被拒（`Bad username or password`）→ Broker 已就位，只差账号口令**；TLS/ACL/retain 仍待对方确认 |
| **B7** ⚠️ | **采集速度（读取速度）由谁告知**：上位机「设置 → 读取速度和超时」里可改（实测 100 ms），但 `SensorData` / `SensorStat` / `*Ret` 报文里**没有任何 interval / readSpeed 字段** | 大屏想显示「设备采集速度」，并随上位机调整自动变化 | **已按报文节奏实测推导**：后端记录 `SensorData` 相邻到达间隔，取最近 60 个的中位数 → `/ready.upstreamDetail.sample` + 快照 `overview.dataIntervalMs`，前端左列「设备采集速度」显示 `123 ms · 8.1 Hz`。上位机把读取速度从 100 ms 调到 500 ms，6 秒内这个数就会跟着变。**若贵方后续在 `sensorConfigRet` 里补 `readSpeed`/`interval` 字段，我方改一处取值即可（更准、不受链路抖动影响）** | `mqtt.ts` → `sampleStats()`；`SnapshotService` → `dataIntervalMs` | 已实现，实测 `intervalMs=123`、`hz=8.1`（配置 100 ms + 总线超时 50 ms 的实际节奏） |

---

## C. 已具备，无需再要（已按《MQTT接口说明.md》实现并自检）

| 能力 | 消息 | 我们用它做什么 |
| --- | --- | --- |
| 实时点位数据 | `SensorData` | 电压、温湿度、在线状态 → 卡片 + 实时表格 |
| 传感器在线/离线 | `SensorStat`（`stateName`） | 离线消息表、点位置灰 |
| 四路 DO 真实状态 | `AnalogIoState`（每 200ms） | 风机三态（运行/待机/停机）的唯一依据 |
| DO 与传感器绑定 | `analogIoBindingsGet` → `analogIoBindingsRet` | 把 `sensorNumber` 映射到 DO1~DO4；已做周期重问（默认 60s） |
| 传感器配置 | `sensorConfigGet` → `sensorConfigRet` | 点位名称、线体、设备型号等元信息 |

---

## D. 我方待办（不需要第三方答复）

> **交付形态已定（2026-12-21）**：前端由我方打包交付；后端把**源码**交给北京侧自行构建运行；上线前必须改一批参数（见 F 节）。

| 编号 | 待办 | 卡点 / 说明 |
| --- | --- | --- |
| ~~D1~~ ✅ | ~~部署方式待定~~ | **已确定**：前端我方打包、后端交源码、部署前改参数。原来的「直连 Broker / 同 compose」不再是待定项——后端在北京侧运行，天然连他们的局域网 Broker |
| **D1-a** ✅ | **前端镜像反代目标已参数化**（原：`deploy/nginx.conf` 写死 `server backend:3000`） | **已按方案②实施**：`deploy/nginx.conf` 的 upstream 改为 `server ${API_UPSTREAM}`，Dockerfile 把它放进 `/etc/nginx/templates/nginx.conf.template`，由官方镜像 entrypoint 启动时 envsubst 生成；`API_UPSTREAM` 默认 `backend:3000`，compose 与三份 env 示例均已接线。现场改 env 即可，**不用重建前端镜像**。注意：该地址在容器**启动时**解析，写错会直接启动失败（`host not found in upstream`），不会静默 502 |
| ~~**D2**~~ ✅ | ~~历史改为第三方落库后，切换 `fetchHistory` 数据源并回归历史自动播放~~ | **2026-12-22 已自解**：改为本系统落 `sensor_history` + 回退第三方；历史回放支持跨重启、跨天查询，模拟点位同样入库。第三方日后提供历史接口，切换只改 `fetchHistory` 一处（等 A2 的答复） |
| ~~**D3**~~ ✅ | ~~参数是否改由第三方权威~~ | **已定（2026-12-22）**：MQTT 模式下第三方无参数接口，权威源为本机 `DATA_DIR/mqtt-params.json`；参数文件按复合主键 `${machineId}:${sensorNumber}` 自动迁移。若日后改走 A3 方案，只改 `ParamGateway` 下游，不动前端 |
| **D4** | 控制权限与审计口径：viewer 是否允许点动风机、审计保留多久 | 可先按现状（仅 admin 可控制、审计落库） |
| **D5** | 断线期间的看板提示样式（现在顶层状态变「MQTT 连接中断，正在重连」，点位整体降级离线） | 需要你确认这个降级是否可接受 |
| **D6** | 后端源码交付包要附一份启动说明（见 G 节），并明确 Node 版本 22（`Dockerfile` 用的 `node:22-alpine`）与 `DATA_DIR` 必须可写 | 源码交付必须带，否则北京侧起不来会来回问 |
| **D8** ⏳ | **离线点位保留策略**：设备断连满 3 个月（90 天）才从「点位离线消息」模块移除，**不删库内历史采样 / 告警 / 审计数据**；到期只摘出展示名单 | **当前未实现**，demo 阶段只挂待办。现状：离线名单为内存派生（`lastSeen` 判在线），`offlineEvents` 内存只留 12 条、重启即清；库内唯一带保留期的是 `sensor_history`（默认 30 天，到期物理删除，与本策略无关）。上正式环境、点位长期驻留后再补：① 记录点位离线时间 `offlineAt`；② 离线名单落库；③ 到期扫描任务（阈值可配，默认 90 天）；④ 明确"摘展示名单≠删库数据" |
| ~~**D7**~~ ✅ | ~~新增 MySQL 驱动~~ | **已完成（2026-12-21）**：新增 `src/db/mysql.ts` + `001/002/003_*.mysql.sql`，`DB_DRIVER` 加 `mysql`，依赖加 `mysql2`，前端零改动。自检 `npm run test:mysql` **54/54**；在真实 MySQL 8.0 上跑全量 smoke **92/0**；容器镜像实测自动建库→播种用户→登录→告警落库全链路通过。**连接串由我方在部署时填写**（改 `DB_DRIVER` + `DATABASE_URL` 两行） |
| **D9** ⏳ | **在线 `SensorStat` 即时回填内存在线态**（边角） | 当前只收到在线 `SensorStat`、尚未来下一帧 `SensorData` 时，内存点位在线态要等下一帧重算才恢复；主流路径已被在线数据帧自愈覆盖，此为极端边角。后续可在 `ingestSensorStat` 在线分支直接回填 `latest.online`，与 `ingestSensorData` 口径对齐 |
| **D10** ⏳ | **风机写命令在途并发/串行约束** | `analogIoWrite` 回执超时后暂无在途并发限制；大屏前端「风机控制」条当前整体隐藏（`SHOW_FAN_CONTROL=false`），风险低。恢复按钮前补：在途读/写期间禁止并发发帧、超时或拒绝即销毁/重连补发（口径参照桌面端 Modbus 继电器链路加固），避免同一继电器被多帧同时驱动 |

---

## F. 部署前必改参数清单（我方交付 / 北京侧落地）

### F1 后端（源码交付，改 `.env` 即可）

| 变量 | 当前默认值 | 部署前要改成 | 影响 |
| --- | --- | --- | --- |
| `UPSTREAM_MODE` | `mock` | **`mqtt`** | 不改成 mqtt 就还在看模拟数据 |
| `MQTT_URL` | `mqtt://182.48.106.18:11883`（第三方正式地址，已实测端口通） | 一般不用改；对方换机才改 | 连不上就没数据 |
| `MQTT_USERNAME` / `MQTT_PASSWORD` | `CHANGE_ME_MQTT_USER` / `CHANGE_ME_MQTT_PASSWORD` | **填第三方给的账号口令**（匿名连接会被拒：`Bad username or password`） | 认证失败会被 Broker 断开 |
| `MQTT_MACHINE_ID` | `machine-001` | 现场机器 ID | 决定收哪台设备的报文 |
| `MQTT_TOPIC_DATA` / `MQTT_TOPIC_COMMAND` | `esd/sensor/data` / `esd/sensor/command` | 若对方改过主题则同步 | 订阅不到数据 |
| `MQTT_VOLTAGE_FIELD` / `MQTT_VOLTAGE_SCALE` | `elec` / `1` | 对方若以 kV 上报则 `SCALE=1000` | 判级全错 |
| `DATA_DIR` | `./data`（相对工作目录；容器内工作目录 `/app`，即 `/app/data`） | 源码部署时可保持默认，只要该目录可写 | 用户/告警/审计 + 工艺参数都落这里 |
| `MQTT_PARAMS_FILE` | `mqtt-params.json` | 一般不改 | **阈值实际值在这个文件里**，不在 env |
| `CORS_ORIGIN` | `http://182.48.106.18:10001,http://182.48.106.18:8080,http://localhost:8080,http://127.0.0.1:5173` | 同源反代时不用改（后端另有「Origin 与 Host 相同即放行」规则）；仅跨主机调用时追加 | 不改也不影响同源访问；跨主机才可能被拦 |
| `AUTH_MODE` | `static` | 先保持 `static`（固定账密 admin/admin123、viewer/viewer123，不签发 JWT、不写用户表）；后续要在线管账号改 `jwt` | 决定登录来源；`static` 下账号写死在代码里 |
| `STATIC_ADMIN_TOKEN` / `STATIC_VIEWER_TOKEN` | `esd-static-admin-token-2026` / `esd-static-viewer-token-2026` | 建议换随机串（≥16 位、两者不同） | 默认值是公开示例，知道即可伪造 Bearer |
| `ADMIN_PASSWORD` / `VIEWER_PASSWORD` / `JWT_ACCESS_SECRET` | 空 | **仅 `AUTH_MODE=jwt` 必填**，换随机值 | jwt 模式不配则启动即 FATAL |
| `DB_DRIVER` | `memory` | 接第三方 MySQL 8.0 时改成 **`mysql`**（已支持）；PostgreSQL 驱动与迁移已移除，只剩 `mysql` / `memory` | 决定用户/告警/审计/采样历史/链路配置存在哪；`memory` 落 `DATA_DIR/esd-store.json` |
| `DATABASE_URL`（`DB_DRIVER=mysql`） | `mysql://esd-user:<口令>@182.48.106.18:23301/esd-monitor` | **主机/端口/账号/库名均已定**（第三方 MySQL 8.0.33：`182.48.106.18:23301`，库 `esd-monitor`），部署时只填口令 | 账号 `esd-user` 只有 `esd-monitor.*` 权限，写别的库名会 `ER_DBACCESS_DENIED_ERROR`；前缀不匹配会启动即报错 |
| `MQTT_CMD_WRITE_MSGTYPE` / `MQTT_CMD_WRITE_ACK_MSGTYPE` | `analogIoWrite` / `analogIoWriteRet` | 对方网关若用自己的命名，改这两个 | 风机控制请求/回执的消息类型；改这里不用改代码 |
| `MQTT_COMMAND_TIMEOUT_MS` | `3000` | 按对方网关写线圈耗时调整（300~30000） | 超时按「未执行」处理，不重发 |
| `UPSTREAM_POLL_INTERVAL_MS` | `6000` | 可下调到 `1000~2000` | MQTT 是推模式，调小可让大屏刷新更快 |
| `MQTT_RAW_LOG` | `auto`（生产=关） | 现场取证/排障时改 `on`，排完改回 | 原始报文落 `DATA_DIR/mqtt-raw.log`（20MB×5 轮转）；生产常开会持续占盘，默认关 |
| `MQTT_RAW_LOG_KEEP` / `MQTT_RAW_LOG_MAX_BYTES` | `5` / `20000000` | 磁盘紧张时调小 | 日志最大占用 ≈ `MAX_BYTES × (KEEP+1)`，默认约 120MB |

配置好之后阈值（`200/600/1300`）可在「配置」弹窗里改，改完落 `DATA_DIR/mqtt-params.json`，重启不丢。

### F2 前端（我方打包交付）

| 项 | 当前值 | 部署前要确认 | 影响 |
| --- | --- | --- | --- |
| `VITE_API_BASE_URL`（构建时） | 未设 → 相对路径 `/api/v1` | 保持相对路径最省事（同域反代）；若要指向独立域名则在 **build 时**传入 | 改这个会引入跨域，需同步改 `CORS_ORIGIN` |
| nginx `upstream api_backend` | `${API_UPSTREAM}` 模板，默认 `backend:3000` | 后端不在我方 compose 里，则改 `.env` 的 `API_UPSTREAM=<主机>:<端口>`（**不带 `http://`**） | 不改则 `/api` 指向不存在的 `backend` 主机，nginx **启动即失败**（不是 502） |
| `HTTP_PORT`（compose 映射） | `8080` | 按现场端口 | 对外访问端口 |

---

## G. 后端源码交付给北京侧的启动步骤（随包附上）

**交付物**：`交付包-esd-web-screen-20261221/02-后端源码/`（共 68 个文件、0.58 MB，直接可拷；同名历史 zip 为 `dist-docker/esd-web-screen-backend-src-<时间戳>.zip`），内含 `src/`（含 `db/migrations/*.sql`）、`tests/`、`package.json`、`package-lock.json`、`tsconfig.json`、`Dockerfile`、`.dockerignore`、`.env.example`、`README.md`。

> 打包与自检的完整命令见 `docs/交付打包操作手册.md`（含前端镜像/静态产物两种交付格式）。

**不要直接打包 `backend/` 整个文件夹**——里面有 `node_modules/`（几十万文件）、旧 `dist/`、`data/`（含本机用户口令哈希与告警/审计数据）、`.tmp-e2e-data/`。上面的 zip 已排除这些。

```bash
# 1. 环境：Node 22（与 Dockerfile 的 node:22-alpine 对齐，package.json engines 已声明）
node -v

# 2. 装依赖并构建（构建需要 devDependencies，故先全装）
npm ci
npm run build

# 3. 按 F1 写好 .env（注意：本服务不读 .env 文件，需要用进程环境变量注入；
#    Node 22 最简单：node --env-file=.env dist/index.js；也可 docker --env-file / systemd EnvironmentFile

# 4. 启动（工作目录保持在项目根，迁移 SQL 靠 src/db/migrations 兜底）
node --env-file=.env dist/index.js

# 5. 自检
curl http://127.0.0.1:3000/api/v1/health   # {"code":0,"message":"ok"}
curl http://127.0.0.1:3000/api/v1/ready    # upstream 应为 "mqtt"，ready=true

# 6. 需要取证时（可选）：打开原始报文日志，重启后即可在 data/mqtt-raw.log 看到收发原文
#    MQTT_RAW_LOG=on
```

注意事项：

1. **不读 `.env` 文件**（`src/config/env.ts` 直接读 `process.env`），交付时要说清注入方式；
2. `DATA_DIR` 默认 `./data`（相对工作目录），必须可写，否则用户播种、告警、工艺参数全部失败；
3. 环境变量缺失会**启动即失败并打印清单**（如 mqtt 模式缺 `MQTT_URL`），属预期设计，不要当崩溃；
4. 冒烟自检可跑 `npm run smoke`（默认 `AUTH_MODE=static`，直接用固定口令 `admin123`；jwt 模式用 `SMOKE_PASSWORD=<管理员口令>` 覆盖），静态模式期望 **89 PASS / 0 FAIL**；
5. 迁移 SQL 不被 `tsc` 复制，代码会回退到 `src/db/migrations`，所以**别只拷 `dist` 过去**；自带 Dockerfile 里已显式复制；
6. 当前鉴权是**静态账密**：`admin/admin123`、`viewer/viewer123` 写死在 `src/modules/auth/staticAuth.ts`，登录发固定 Bearer，不签发 JWT、不读写 `app_user`；`AUTH_MODE=static` 时「用户管理」只读（写操作 409）。改密码要么改代码，要么切 `AUTH_MODE=jwt`。

**交付包实测（2026-12-21）**：解压到干净目录 → `npm ci`（180 包，7s）→ `npm run build` → `node dist/index.js` → `/api/v1/ready` 200、`/api/v1/health` 200、`/api/v1/snapshot` 6 个点位、自动生成 `data/esd-store.json`；另用包内 `Dockerfile` 独立构建镜像成功，镜像内 Node v22.24.0、`dist/db/migrations` 三份 SQL 齐全。

---

## H. 可以直接发给第三方的一段话（问询稿）

> 我们已完成大屏侧的 MQTT 接入（订阅 `esd/sensor/data`，已消费 `SensorData`、`SensorStat`、`AnalogIoState`，并主动查询 `analogIoBindingsGet` / `sensorConfigGet`）。**写 DO 的命令不再等贵方提供**——我方可按贵方现有报文风格自定，已在 `docs/风机DO写命令协议-v1.md` 写定 v1（请求 `analogIoWrite` / 回执 `analogIoWriteRet`），麻烦贵方网关按该文档第六节实现接收端；若贵方已有自己的 `msgType` 或错误码体系，把文档发我方替换即可（我方改配置，不改代码）。仍需要贵方给的两项：
> 1. **历史数据查询**：是走 MQTT 命令还是 HTTP 接口？请给调用方式、参数、返回样例与可查跨度；
> 2. **工艺参数（阈值）由谁维护**：设备是否支持参数读写消息？若支持请给 `msgType` 与 payload；若只在大屏侧维护，请书面确认不回写设备。
> 另：**MySQL 连接串由我方在部署时定**（`mysql://esd_screen:<口令>@<主机>:3306/esd_screen`），贵方只需放通 3306、提供可建库建表的账号权限。
> 还需确认口径：`elec`/`elecO`/`field` 的单位（是否 kV）、`lineId`/`unitId` 与厂区对应关系、是否会有多台设备（多个 `machineId`）、告警等级以设备上报还是大屏判级为准、Broker 正式地址与账号（是否启 TLS）。

---

## I. 实机联调结果（2026-12-21，已打通）

### I1 现场连接参数（来自上位机 `ZKFL_mems_online_6.0.0.8` 的 `.confMemsOnline.ini`，含明文口令，属敏感信息）

| 项 | 值 |
| --- | --- |
| Broker | `182.48.106.18:11883`（公网，TCP 实测可达；1883 未开） |
| 账号 | `adccc` / `qsqsqs12315`（**勿随交付包外发**） |
| 机器 ID | `machine-001` |
| 上报主题 / 订阅主题 | `esd/sensor/data` / `esd/sensor/command` |
| QoS / 保留消息 | 1（至少一次）/ false |
| 上位机重连间隔 | 5000 ms |

对应环境变量：

```bash
UPSTREAM_MODE=mqtt
MQTT_URL=mqtt://182.48.106.18:11883
MQTT_USERNAME=adccc
MQTT_PASSWORD=<见上方>
MQTT_MACHINE_ID=machine-001
MQTT_TOPIC_DATA=esd/sensor/data
MQTT_TOPIC_COMMAND=esd/sensor/command
MQTT_QOS=1                       # 对方用的是 QoS1，我方默认 0，建议对齐
MQTT_VOLTAGE_FIELD=elec          # 实测 elec 就是 V，SCALE 保持 1
MQTT_VOLTAGE_SCALE=1
```

### I2 抓包结果（45 秒，310 条报文，全部在 `esd/sensor/data`）

| msgType | 频率 | 关键字段 | 我方处理 |
| --- | --- | --- | --- |
| `SensorData` | ≈4.4 条/秒 | `sensorNumber=W03Z-GZ`、`elec≈57.3`（V）、`elecStr="57.3"`、`stat=5`、`lineId=L1`、`name="1"`、`rotateSpeed=0`、`temp=0`、`humi=0` | 点位电压/在线/分区 |
| `AnalogIoState` | ≈2.4 条/秒 | `data[0]={DO1..DO4:false, connected:true, ip:"192.168.0.233", port:3022}` | 离子风机三态（权威源） |

主动查询也有回应：

- `analogIoBindingsRet`：设备 `192.168.0.233:3022`，**channel 1 ↔ `W03Z-GZ`（sensorName `L1-1`，threshold 200）**，channel 2~4 未绑定；
- `sensorConfigRet`：`W03Z-GZ` → `name="1"`、`lineId="L1"`、`deviceType=JDC_M03`、`ip=192.168.0.233`。

即：**传感器数据和离子风机 DO 状态都是真实上报的，不需要上位机改任何东西**。

### I3 大屏实际表现（后端 mqtt 模式 + 前端 5173，实测）

| 位置 | 显示 |
| --- | --- |
| 左列实时概况 | 1 在线传感器、0 离线、1 接入点位、在线率 100%、正常率 100% |
| 报警统计 | 一级/二级/三级 0、峰值 59 V |
| 点位卡片 | `L1 · 1`、`+58 V`、告警级别「无」、风机状态「待机」、角标 `SENSOR · W03Z-GZ` |
| 实时点位表 | 12 行滚动，`L1 / 1 / +57.x V / 正常 / 0.0℃·0.0% / 时间` |
| 离线消息 | 「暂无离线消息，所有点位在线」 |

`GET /api/v1/ready` → `upstream=mqtt`、`ready=true`；`/api/v1/snapshot` → 1 点位、`fanStatus=stop`（待机）。

### I3.5 复测（2026-12-21，正式地址 + 当前代码）

用户给出正式地址后，从开发机直连公网复测（`MQTT_QOS=1`、`DB_DRIVER=memory` 临时库）：

| 检查 | 结果 |
| --- | --- |
| `Test-NetConnection 182.48.106.18 -Port 11883 / 23301` | 均 `True` |
| 匿名连接 Broker | 被拒：`Connection refused: Bad username or password`（不外开放匿名，符合预期） |
| `npm run probe:mqtt --user adccc ...`（15s） | 全 PASS：SensorData 129 帧、AnalogIoState 73 帧、绑定 4 路→实际 1 路生效、串口服务器 `192.168.0.233:3022` 在线 |
| 起完整服务 `/api/v1/ready` | `connected=true`、`SensorData 106`、`sensors.online=1/1`、`bindingChannels=1` |
| `GET /api/v1/snapshot` | 1 点位 `W03Z-GZ`：`fieldV≈95.9`、`level=0`（无）、`fanStatus=stop`（待机）、`online=true`、`temp/humi=0` |
| MySQL 协议探测（假账号） | `ER_ACCESS_DENIED_ERROR`，来源 IP `113.103.91.169` → 端口与服务正常，只差账号 |

### I3.6 填入账密后的验收（2026-12-21，真实 MySQL + 真实 Broker）

| 检查 | 结果 |
| --- | --- |
| MySQL 连接 | `esd-user` + 口令连上 **8.0.33**；`SHOW GRANTS` = `USAGE ON *.*` + `ALL PRIVILEGES ON \`esd-monitor\`.*` → **无建库权限，库名必须用 `esd-monitor`** |
| 启动服务（`--env-file=.env`） | `driver` 由 `MemoryStore` 变 **`MysqlStore`**；日志无报错；`esd-monitor` 内自动建出 10 张表（`global_config`/`fan_config`/`command_audit`/`alarm_event`/`refresh_token`/`acq_link`/`area_option`/`acq_meta`/`acq_backup`/`app_user`），原有 `text` 表未被动 |
| 阈值播种 | `global_config` 写入 `{"level1":200,"level2":600,"level3":1300}`；`acq_meta` 1 行 |
| `/api/v1/ready` | `upstream=mqtt`、`connected=true`、`SensorData 76`、`sensors.online 1/1`、`bindingChannels 1`、`driver=MysqlStore`、`authMode=static` |
| 登录（静态账密） | `admin/admin123` 成功，返回 `.env` 里配置的随机 `STATIC_ADMIN_TOKEN`（证明 env 生效） |
| `/api/v1/snapshot` | 点位 `W03Z-GZ`：电压 ≈92 V、级别「无」、风机「待机」、在线；在线率 100% |
| MQTT 订阅 QoS | `.env` 设 `MQTT_QOS=1` 与上位机对齐，日志 `mqtt_subscribed qos:1` |

> 备注：静态账密模式不写 `refresh_token` 表（令牌是固定串，不走库），所以该表为 0 行属预期。

### I3.7 前端端口不定时的跨域处理（2026-12-21）

现场前端对外端口可能是 `10001` 或别的值，IP 固定 `182.48.106.18`。为避免每次换端口都改配置，后端 CORS 改为两条放行规则：

1. `CORS_ORIGIN` 列表命中（逗号分隔，精确匹配）→ 回显该 Origin；
2. **`Origin` 的 host:port 与请求 `Host` 相同** → 回显（等价同源；nginx `proxy_set_header Host $host` 会把前端地址透传过来）。

实测（`node:http` 直接构造请求头，避免 fetch 对 Origin 的限制）：

| 场景 | 结果 |
| --- | --- |
| `Origin: http://182.48.106.18:10001` + `Host: 182.48.106.18:10001` | `ACAO: http://182.48.106.18:10001` |
| `Origin: http://182.48.106.18:12345` + 对应 Host（不在列表内） | `ACAO` 回显该端口 → 换端口免改配置 |
| `Origin: http://esd.example.com:10001` + 同 Host | 回显（用域名/网关同理） |
| `Origin: http://evil.example.com` + `Host: 182.48.106.18:10001` | 无 `ACAO`，拒绝 |
| 预检 `OPTIONS /api/v1/auth/login` | `204` + `ACAO` + `Allow-Methods: GET,POST,PUT,PATCH,DELETE` + `Allow-Headers: Content-Type,Authorization,X-Request-Id` |

踩坑记录：`cors` 的 `origin` 回调必须回传 **Origin 字符串**，回 `true` 时它不会发 `Access-Control-Allow-Origin`，浏览器仍判定为跨域失败。

结论：**地址已就位、链路可复现打通**；剩余阻塞只有两处账密（MQTT、MySQL）由实施人填。

### I4 结论与仍然待现场确认的点

✅ 已确认：传感器电压/在线/分区、离子风机 DO 状态、点位命名与绑定关系全部接收正常，**「接收」这一目标已达成**。

⚠️ 还需现场确认（不阻塞，但要闭环）：

1. **风机运行态**：现在 DO1=false → 显示「待机」。把离子风机开起来后应变为「运行」；这一步需要现场动手（我方不下发控制命令，避免误动设备）。
2. **写 DO 控制**：我方已按自定协议 v1 实现 `analogIoWrite`（见 `docs/风机DO写命令协议-v1.md`），但 ZKFL 上位机**尚未实现接收端**，现在点「运行」会按超时失败并给出明确提示，属预期。
3. **温湿度全 0**：`SensorData.temp/humi` 恒为 0，若传感器本身不带温湿度，界面建议留空而不是显示 `0.0℃ / 0.0%`。
4. **`field` 字段异常**（实测 `6.37e-43`）：确认是无效值，我方取 `elec`，`MQTT_VOLTAGE_FIELD` 保持默认。
5. **时间无时区**：`datetime` 形如 `2026-12-21T15:50:38.226`（无偏移）。本机 CST 解析正确；若部署机是 UTC，会整体偏 8 小时，需在部署时确认容器时区（`TZ=Asia/Shanghai`）。
