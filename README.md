# 静电监控网页大屏（前后端 + Docker）

在 `esd-screen-monitor` 桌面工具与原型《静电监控系统大屏(1).html》基础上重构的 **B/S 网页大屏**：
后端调用第三方接口接收传感器与风机数据，前端按功能模块组织，整体用 Docker 交付第三方部署。

## 一、架构决策（每项的理由）

| 决策 | 选型 | 理由 |
|---|---|---|
| 项目结构 | `frontend/` + `backend/` 双工程，前端按 `features/` 功能模块、后端按 `modules/` 功能 + 三层 | 大屏状态多、弹窗多、实时流，组件化与分层最易演进 |
| 前端 | Vite + React 18 + TypeScript | 类型安全、按模块拆分；原型 CSS 变量/面板/卡片/表格平移为 `styles/` 多文件 |
| 后端 | Node 22 + Express + TypeScript，`routes → service → repository` | REST 规范清晰；控制器不写业务、服务层不依赖 HTTP 对象 |
| 数据源 | 第三方是唯一数据源（`upstream/` 适配器：`http` 拉取 / `mqtt` 直连 Broker / `mock` 演示），本地内存快照 + SSE 广播 | 图一实施图中现场设备已由第三方汇聚，本系统不重复采集、不双写；`mqtt` 模式下按报文到达节奏自适应推送（0.5~3s） |
| 数据库 | 第三方托管的库里只存**本系统自有数据**：用户/角色、刷新令牌、控制审计、告警事件、采样历史；`DB_DRIVER` 取 `mysql` 或 `memory` | 第三方 MQTT 只推实时值不存历史，采样历史由本系统降采样落库；工艺参数见下行，避免双主源 |
| API | REST `/api/v1/*` + SSE `/api/v1/stream` | 读写语义清晰；大屏单向推送用 SSE 最轻，自带断线重连 |
| 认证 | JWT access(15min，前端内存) + refresh(服务端存储、httpOnly Cookie，轮换)；`viewer`/`admin` 角色 | 大屏**未登录即锁屏**：不展示任何点位，告警条只说「无用户登录，系统未启用」（登录过期等刚发生的提示会先显示完 10s 再回落到这句）；登录成功后顶栏显示用户名与角色，不再额外往播报条塞「已登录」提示；登录后 `viewer` 只读展示，写操作与用户管理仅 admin；服务端每次回查库中用户状态 |
| 交付 | Nginx 静态+反代容器 + Node API 容器，`docker compose up -d --build` | 第三方无需 Node 环境，只需域名指向 8080 端口 |

## 二、与桌面工具的差异（回答"存储功能还需要保留吗"）

**不保留**本地 JSON 采样库：`ESD-DB/` 按年文件、存储目录选择、容量预估、清空、本地历史回放 —— 这些属于桌面直连硬件与本地落盘，新架构中由第三方接口和数据库承担，重复落盘会造成双写。**桌面采集进程不迁移**，但「串口服务器链路 / 厂区管理」的配置能力按下述方式以元数据形式保留。

**保留并升级**：全局阈值/声音配置、风机阈值与继电器、链路点位参数 → **第三方参数接口**（`GET/PUT /monitor/params`，`ParamGateway` 读透缓存）；报警记录 → `alarm_event` 表（0→≥1 开事件、回 0 关事件）；历史曲线 → 优先读本系统落库的 `sensor_history`（见下节），窗口内无数据时回退第三方历史接口（`UPSTREAM_HISTORY_PATH`）；实时趋势 → 第三方快照的进程内滚动缓存（`TrendBuffer`）。本地库只存自有元数据与采样历史，不再保存任何工艺参数。

**报警记录（对齐桌面工具）**：顶栏「📋 告警记录」弹窗的查询与分页沿用桌面工具的做法——厂区下拉 + 等级胶囊多选（徽标显示各等级条数，忽略等级自身筛选）+ 状态 + 时间窗（近 1 小时 / 近 24 小时 / 近 7 天，右端在打开或改筛选时定格，翻页不再滑动）+ 页码分页（首末页与当前页邻页、`…` 省略、每页 10/20/50/100 条），末页越界自动回退；列含开始时间/厂区/点位/通道/等级/触发峰值/持续/状态/恢复时间。

**点位详情（新增，参照桌面工具 detail-modal）**：点击任一点位卡片打开详情弹窗，含「⚡ 实时监测 / 📜 历史回放」两个页签。实时页签为半圆渐变仪表+指针、当前静电压与等级、温度/湿度/最后更新/风机状态、设备统计（近段时间：采样总数/正峰值/负峰值/平均值/最高等级，窗口时长按实际帧间隔推算）与实时静电趋势（最近 120 点、自适应量程、阈值虚线、悬停提示）；历史页签支持起止时间/最近 1 小时查询、趋势图与分页明细表（序号/时间/静电值/等级/温度/湿度）。`viewer` 登录后可查看，属展示界面；趋势图用 SVG 自绘，不引入图表库，且按容器实际像素自适应：刻度数量随宽度/高度增减、首末标签固定在画布内不被裁切，采样点远多于像素列时按列抽稀并保留每列极值（尖峰不丢）。

**历史采样落库（新增）**：第三方 MQTT 只推实时值、不保存历史，所以本系统自己攒一份到 `sensor_history` 表（`DB_DRIVER=memory` 时落到 `DATA_DIR/esd-store.json` 的 `history` 字段），让「历史回放」在**服务重启后、跨天查询**时仍然有数据：

- 写：每次快照刷新按 `HISTORY_PERSIST_INTERVAL_MS`（默认 5000ms）降采样，一个点位一行；虽然采集 2Hz，但没必要 2Hz 存库。设 `0` 可整体关闭落库。
- 读：`GET /points/:id/history` 先查库；库中该窗口没有数据时回退到适配器进程内环形缓冲（覆盖「刚接上还没入库」的情况）。等级仍按**当前阈值**重算，历史行不回放旧阈值。
- 保留期：`HISTORY_RETENTION_DAYS`（默认 30 天），启动后第一次刷新与之后每小时清理一次更早的数据。
- 模拟模式点位同样入库，所以演示点位的历史回放也不会是空的。

**用户权限管理（新增）**：`viewer` 登录后只能看展示界面（未登录不展示任何点位、大屏锁屏），`admin` 可编辑配置、控制风机、管理用户。口令 scrypt+随机盐，JWT 带 `role/ver`；服务端每次写请求回查库中 `enabled/role/ver`，停用/降级/改密后旧令牌立即失效。首次启动由 `ADMIN_USER/ADMIN_PASSWORD` 与 `VIEWER_USER/VIEWER_PASSWORD` **按角色分别播种**管理员和只读账号（某角色已存在则跳过，老库升级后会自动补种缺失的 viewer；viewer 有内置默认口令，生产请显式覆盖），之后在顶栏「👥 用户管理」弹窗中新增/改角色/启停/重置密码/删除。前端按角色隐藏编辑入口，后端 `requireRole('admin')` 强制校验（双保险）。

**配置弹窗新增**「点位风机配置 → 继电器设置」，字段对齐已连通的串口服务器实物：`enabled`（启用真实继电器，关闭则模拟模式只记录不驱动）、`host`（串口服务器 IP，如 SLK-S508R）、`port`（开关量 IO 端口，默认 3022）、`slaveId`（Modbus 从站，默认 1）、`doChannel`（DO 路号 1~4）、`reverseDirection`（反转开关方向，常闭触点时勾选）。另有「🔌 测试连接」只读探测；保存后立即生效、无需重启，切换前会先安全停机；同串口服务器下 DO 路号不可重复。默认 `autoMode=false` 且 `relay.enabled=false`，避免误动作；开启自动联动后 60s 节流。

**点位去重口径（同一台设备只算一个）**：现场换设备/改型号时，上位机会给**同一个串口服务器、同一个从站地址**换一个 `sensorNumber`（实测 `M03A-01` → `M03A-011`），两个编号各成一条点位，其中旧编号会变成一条「永远离线、再也回不来」的重复点位。现在按物理身份归并：**同一 `ip:port` + 同一从站地址 + 同一点位名称（含厂区）** 视为同一台传感器，只保留最后上报最新的那个编号（值、型号、厂区都取最新那条），旧编号连同它的离线记录一起从卡片区、实时表、离线名单和「实时链路」里隐藏；链路在线数（如 `在线 1/3` → `在线 1/2`）与厂区计数同步纠正。名称或从站地址任一不同则不合并——那多半是真配置错了，留出来才看得见。

**左列概况与静电压口径**：左列按桌面工具截图分为「实时概况」（在线传感器/离线/接入点位/在线率四宫格 + 设备采集速度）与「静电报警统计」（一级/二级/三级报警/峰值(V)），全部由第三方快照点位派生，不新增数据源。静电压统一以 **V** 为单位：正数带 `+`、负数保留 `-`、0 不带符号；报警等级按 `|V|` 与阈值比较；峰值(V) 取近 2 分钟全场最大 `|V|`。

**采集链路配置（新增）**：顶栏「🔗 链路配置」独立弹窗，对齐桌面工具「串口服务器配置」——每条链路可配 IP/端口/间隔ms/超时ms/模拟模式/启用链路，每条从站通道可配从站地址、厂区编码、点位名称、通道 ID 与独立阈值；支持「🏭 厂区管理」「＋ 添加链路」「＋ 添加从站通道」「测试连接」「撤销修改 / 保存设置」。弹窗固定在可视区域高度内、长列表只在内容区滚动，链路标题栏吸顶且常驻「＋ 添加从站」，100% 缩放即可看全所有链路与按钮。字段与 `ESD-CONFIG/screen-config.json` 兼容；默认种子（无第三方环境时）已收敛为**单链路 L1 / 6 个从站通道 / 5 个厂区**，通道 `deviceId` 与大屏实际展示的点位（`P01..P06`）一一对应，保证「链路配置」弹窗里的点位与大屏所见一致；现场接入时再按真实串口服务器补充链路。参数整份写回第三方接口，本系统不留本地「上一版」快照（回滚走第三方自己的版本历史）；`001/002` 的参数表保留为历史兼容占位，代码不再写入。独立阈值按 `deviceId` 覆盖全局阈值判级；本系统不直连串口服务器，配置仅作元数据。「实时链路」每条从站行直接标出**设备上报**的 DO 绑定（DOx · 继电器 ip:port）、风机启停阈值、阈值来源与三级报警阈值（逐项常显，没报写「未上报」，不用网页默认值顶替）。同一批设备上报项在三个位置都能看到：**点位详情 → 设备统计**（报警阈值并标注来源「上位机上报 / 链路独立阈值 / 全局阈值」、DO 绑定、风机阈值、继电器状态与设备参数）、**配置弹窗 → 运行状态（只读回填）**（启动/停止阈值、阈值来源、报警阈值、判级依据）、**配置弹窗 → 继电器实时状态**（地址、连接、从站、DO 路、常闭反转、启用、连接超时、重连间隔）。

**必备功能**：每个点位风机工况用内联 SVG 绘制（`frontend/src/features/fan-control/FanIcon.tsx`，三态：运行旋转 / 待机静止 / 故障红闪，纯代码不依赖图片资源，内网离线也清晰），按后端 `fanStatus` 切换；每张卡片带「运行/停止」按钮，二次确认后 `POST /api/v1/fans/:id/command`，后端转发第三方、写审计、SSE 广播，全屏同步（未接网关前用 `SHOW_FAN_CONTROL` 关掉整条控制条）。

## 三、目录结构

```
esd-web-screen/
├─ docker-compose.yml          # 双容器编排
├─ .env.example                # 环境变量占位（真实 .env 不入库）
├─ deploy/
│  ├─ frontend.Dockerfile      # 多阶段：npm build → nginx
│  └─ nginx.conf               # 静态托管 / 反代 / 安全头 / 限流 / SSE 关闭缓冲；反代目标为 ${API_UPSTREAM} 模板
├─ tools/gen_fan_gifs.py       # 早期三态风机 GIF 生成器（现已改为内联 SVG 的 FanIcon，脚本仅留档）
├─ scripts/kill-dev-ports.ps1  # 启动脚本前置清理：只结束属于本仓库的残留 node/cmd 进程
├─ docs/
│  ├─ ARCHITECTURE.md          # 整体规划与架构决策
│  ├─ API.md                   # REST 规范 / 错误结构 / SSE / 第三方接口契约
│  ├─ DEPLOY.md                # 第三方部署与运维手册
│  ├─ DEV-LOCAL.md             # 开发机环境准备（Docker Desktop）/ 本地运行 / 打包构建
│  ├─ 交付打包操作手册.md      # 前端镜像/静态产物、后端源码包的生成与自检步骤
│  ├─ 第三方MQTT融合实施方案.md # MQTT 直连方案与执行记录
│  ├─ MQTT对接缺口与待办.md    # 需第三方补齐的接口/口径 + 我方待办 + 部署前必改参数
│  └─ JWT-KEY-SETUP.md         # JWT 密钥生成与配置
├─ frontend/src/
│  ├─ api/                     # client.ts(类型化 fetch + 401 刷新重试) / endpoints.ts / stream.ts
│  ├─ core/                    # format.ts / useSnapshot.ts
│  ├─ types/domain.ts          # 与后端共享语义的领域类型
│  ├─ styles/                  # tokens/base/layout/card/modal/links/users/detail/animation（原型视觉基线）
│  └─ features/                # header / overview / point-cards / fan-control(FanIcon 内联 SVG) /
│                              # realtime-table / offline-table / config-modal / link-config /
│                              # point-detail(Gauge/TrendChart/PointDetailModal) / users / alerts
└─ backend/src/
   ├─ config/env.ts            # zod 集中校验，启动快速失败
   ├─ errors/ · middleware/    # 类型化错误、全局处理、requestId、鉴权、边界校验、限流
   ├─ shared/                  # logger(JSON) / response(统一信封) / types / context(依赖注入)
   ├─ db/                      # store 接口 + mysql / memory 实现 + 幂等迁移 SQL(001~004，MySQL 方言)
   ├─ upstream/                # 适配器（http / mock / mqtt）+ 报文日志(rawLog) + 字段归一化 + ParamGateway + relayFrame + poller + 采集节奏
   ├─ realtime/                # EventBus(SSE) / SnapshotStore 内存快照 / TrendBuffer 趋势缓存 / SnapshotService 业务编排
   ├─ modules/                 # auth / users / points / fans / links / config / events / stream / health / diagnostics
   └─ app.ts · index.ts        # 装配 / 启动 / 优雅停机
```

## 四、本地开发

```bash
# 1) 后端：复制 .env.example 为 .env 并填写（本地可用 DB_DRIVER=memory、UPSTREAM_MODE=mock）
cd backend && npm install && npm run dev        # http://localhost:3000

# 2) 前端：Vite 代理 /api → 3000
cd frontend && npm install && npm run dev      # http://localhost:5173

# 3) 编译检查
cd backend  && npm run build
cd frontend && npm run build
```

Windows 开发机的 Docker Desktop 安装、环境变量最小集、`npm.ps1` 执行策略等细节见 `docs/DEV-LOCAL.md`。

### 本地一键启动脚本（Windows，仓库根双击）

| 脚本 | 数据源 | 用途 |
| --- | --- | --- |
| `dev-start.bat` | `UPSTREAM_MODE=mock` + `DB_DRIVER=memory` | 纯本机开发，假数据、不碰任何真实设备 |
| `dev-start-mqtt.bat` | `UPSTREAM_MODE=mqtt`，参数取自 `backend\.env.live` | 连真实 Broker，看实机传感器与离子风机状态 |
| `backend\_run-live-backend.bat` | 同 `.env.live`，只起后端 | 改完后端代码只重启后端（Vite 保持不动；先关掉正在跑的后端窗口再双击） |

注意事项：

1. **两个脚本不要同时开**，但已不再需要手工关窗口：两个脚本启动前都会先跑 `scripts/kill-dev-ports.ps1`，把**属于本仓库**的残留 `node`/`cmd`（含上次遗留的 `ESD-Backend-3000`、`ESD-Frontend-5173` 空窗口）清掉；端口被本项目后端占用时 `dev-start-mqtt.bat` 会先试 `/api/v1/health`，通就**复用**该后端、只起前端。只有 3000 被**非本项目**程序占用时才报冲突并提示 `taskkill /PID <pid> /F`；清理脚本对不属于本仓库的进程只报告、不动手。
2. 切换数据源 = 关掉旧的两个窗口，再双击另一个脚本。**光刷新浏览器页面不会切换数据源**——数据源是后端进程启动时定的。
3. `dev-start-mqtt.bat` 读 `backend\.env.live`（已被 `.gitignore` 的 `.env.*` 规则忽略，不会进版本库）。第一次用请把 `backend\mqtt-live.env.example` 复制成 `backend\.env.live` 并填 Broker 地址 / 账号 / 口令。后端**不加载 `.env` 文件**，只认进程环境变量，所以实机参数只能通过这个脚本（或自己 `set` 后再 `npm run dev`）注入，直接改 `backend\.env` 对 `npm run dev` 无效。
4. 启动前端必须用 `npm run dev`。写成 `npx run dev` 会报 `npm error could not determine executable to run`——`npx` 会把 `run` 当成包名去找。
5. 验证数据源：`curl http://localhost:3000/api/v1/ready`，看 `upstream` 是 `mock` 还是 `mqtt`，`upstreamDetail.connected` 应为 `true`；连不通时 `snapshot.overview.networkStatus` 会显示「MQTT 连接中断，正在重连」。
6. **`.bat` 文件必须整份纯 ASCII（不用中文）+ CRLF 行尾**。cmd 按块读批处理时会在 UTF-8 多字节字符边界错位切行，中文注释会让双击后满屏 `'xxx' 不是内部或外部命令`，严重时后续 `set` 没生效导致后端起不来。两个启动器现已全部改为英文提示（`_run-live-backend.bat` 当年就是踩这个坑改的）；改这两个脚本时保持英文。
7. 采集节奏、推送周期与本次多机接入的改动，见 `docs\采集节奏与推送方案-v1.md`；回归自检：`cd backend && npm run test:mqtt && npm run test:alarm && npm run test:sse`。
8. 想事后追查「第三方当时到底发了什么」，见下节《MQTT 原始报文日志》。

### MQTT 原始报文日志（开发 / 现场溯源）

`UPSTREAM_MODE=mqtt` 时，后端会把**收发的原始报文**逐条追加写入 `backend/data/mqtt-raw.log`（生产在 `/app/data/mqtt-raw.log`，与数据卷同目录，容器重启不丢）：

- JSONL 一行一条：`{ts, dir, topic, qos, retain, msgType, bytes, payload}`；`dir=in` 收、`out` 发、`sys` 记录 connect / subscribe / reconnect / close / error，和报文排在同一条时间线
- **先落盘再解析**：不是 JSON、`msgType` 不认识也留原始字节；二进制转 base64 并带 `encoding:"base64"`
- 批量刷盘（300ms 或 64KB），写盘跟不上只丢弃并计数，不影响采集节奏；单文件 20MB 轮转为 `.1…5`，单条超 4096 字节截断并标 `truncated`
- 开关 `MQTT_RAW_LOG`：`auto`（默认，开发开、生产关）/ `on` / `off`；现场需要取证时改成 `on` 重启即可
- 不登服务器回看：`GET /api/v1/diagnostics/mqtt-raw?lines=200`（仅管理员，只读文件尾部 256KB）
- 细节与自检（`npm run test:rawlog`）见 `backend/README.md` 第 7.6 节

### 用模拟数据预览大屏效果（不接设备也能演示）

在 `🔗 链路配置` 里勾选某条链路的 **模拟模式**，保存即可，不需要填任何数值、也不需要真实设备。

- 该链路的**每个从站都会作为一条「模拟点位」同步出现在大屏上**：卡片、底部实时表格、点位详情都有，并带「模拟」标记。
- 数值不是固定值，而是按剧本动态变化：一条链路内各从站错峰循环「正常 → 一级 → 二级 → 三级 → 回落 → 负压」，周期约 64 秒。所以告警等级、风机转动、KPI 报警数/峰值、实时趋势图都会自己动起来，适合演示和长时间挂屏。
- 模拟点位的主键取从站「通道 ID」，点位名称取「厂区编码 + 设备名」，厂区取名称里的厂区前缀；独立阈值照常生效（没配就用全局阈值）。
- 只影响展示，不读设备、不驱动风机、不写回第三方；真实采集照常跑，取消勾选保存后这些点位立刻从大屏消失，回到真实数据。
- 若某模拟点位的通道 ID 与真实点位主键相同（如 `machine-001:W03Z-GZ`），用模拟值顶替该点位，不会同一个点位出两张卡。
- 链路取消勾选 **启用链路**（即「已停用」）后，该链路下所有从站点位不再上屏：卡片、底部实时表格、点位总数 / 在线率 / 分级统计同步减少，真实点位与模拟点位一样处理；重新启用保存后立即恢复。

### 报警声（按等级发不同声音）

大屏出现报警时按**最高等级**持续发声，等级越高音调越高、节奏越急：

| 等级 | 音色 | 节奏 |
| --- | --- | --- |
| 一级（黄） | 784Hz 单响 | 每 3.0 秒一次 |
| 二级（橙） | 988Hz 连响两声 | 每 2.0 秒一轮 |
| 三级（红） | 1319Hz 连响三声 | 每 1.2 秒一轮 |

- 声音用 WebAudio 现场合成，**不依赖音频文件**，内网 / 离线部署也能响。
- 顶栏 `🔊 报警声` 可一键静音（状态记在浏览器本地）；**浏览器要求先有一次点击/按键才允许播放**，所以首次进入后点一下即解锁，按钮会从 `🔈` 变 `🔊`。
- 声音总开关与「一级/二级/三级」分级勾选沿用 `⚙ 配置 → 声音提醒`，保存后立即生效；`🔔 试听` 播的是当前勾选的最高等级，与大屏实际报警音一致。
- 报警等级全部回落到 0（或勾选被取消、点了静音）时自动停声。

### 底部两张表的自动滚动（对齐桌面工具）

`实时点位静电数据` 与 `点位离线消息` 在行数超出一屏时自动向上滚动，逻辑与 `esd-screen-monitor` 的 `initTableAutoScroll()` 一致：

- **优先自适应、不轻易滚动**：行高按面板可视高度算（`--row-h` = (可视高 − 表头 − 2px) / 行数，限 17–26px，字号随之缩放到 10–13px）先把现有行铺满；只有行数多到最小行高也放不下时才启用下面这套自动滚动，滚动条本身始终隐藏。表格用固定布局 + 单行省略，列宽固定（实时表 14/28/20/9/13/16，离线表 20/30/28/22）保证每行只占一行字。
- **两张表的口径**：`实时点位静电数据` 只列**在线**点位的最新一条；`点位离线消息` 列的是**当前离线点位名单**（厂区 / 点位名称 / 离线·多久 / 最后上报时刻，按最后上报倒序），点行可开详情看历史。**已离线点位不进卡片区**，卡片区只放在线点位，全部离线时给一句居中提示指向右下离线表。

- 速度 **24px/秒**，用 `requestAnimationFrame` + 亚像素累计推进（`scrollTop` 只能取整，直接每帧加 0.4px 会原地不动）。
- 内容溢出时把数据行**再复制一份**拼在真实行后面，滚到真实内容末尾时 `scrollTop -= 原内容高度` 回绕，画面无缝、看不到“跳回顶部”。
- 鼠标移入**暂停**（方便现场停下来看某一行），移出继续；滚动条隐藏，滚轮/触摸仍可手动查看。
- 表头 `sticky` 固定在顶部；未溢出时不复制、不滚动。

## 五、Docker 交付（第三方部署）
```bash
cp .env.example .env      # 填第三方接口地址/令牌、数据库地址、域名来源、管理员口令与 JWT 密钥
docker compose up -d --build
curl http://127.0.0.1:8080/api/v1/ready
```
详见 `docs/DEPLOY.md`。本机镜像构建命令与离线镜像包见 `docs/DEV-LOCAL.md`：内网隔离环境用 `build-images.bat` 出包，先 `docker save` 出 `.tar`（**保留，`docker load` 只认它**），再用 `scripts/tar-to-zip.ps1` 把 tar 的内容文件重打成同名 `.zip` 当发送件，两份都留在 `dist-docker\`。

## 六、待第三方确认（不影响当前开发，切换只改配置/适配器）

1. ~~第三方托管库的连接方式与建表权限~~ → **已确认（2026-12-21）：MySQL 8.0，账号有建表权限，用于存本系统自有元数据**；`Store` 的 MySQL 实现已完成并自检（`npm run test:mysql`）。仍需对方给出：连接串（库名 / 账号 / 密码）、是否允许我们建库，以及网络放通。
2. 第三方接口字段契约，特别是**参数接口** `GET/PUT {UPSTREAM_PARAMS_PATH}` 的字段（别名由 `upstream/http.ts` 的 `normalizeParams` 集中映射）。
3. 域名与 CORS 来源（`CORS_ORIGIN`）、是否由外部网关卸载 HTTPS（决定 Cookie `secure` 与 HSTS）。
4. 继电器控制命令的报文格式（当前为 `{command, relay, coilAction, ts}` JSON，随配置一起下发第三方；`coilAction=close/open` 由后端算定）。
5. 第三方是否提供「测试连接」只读探测接口（`UPSTREAM_RELAY_TEST_PATH`）；未提供时该接口返回 `reachable=false` 并给出原因，不报 5xx。
6. 第三方点位 `id` 是否直接采用 `deviceId`（如 `ESD-01`）——独立阈值按此对齐；若字段名不同，只改 `upstream/http.ts` 的 `normalizePoints`。
7. 第三方参数接口是否提供 **PUT 写回**（仅读时设 `UPSTREAM_PARAMS_WRITE=readonly`，编辑返回明确提示）。本系统不存「上一版」快照，也不做回滚，历史版本与回滚请由第三方接口承担。
8. 第三方参数接口是否需要鉴权以外的额外请求头/签名（当前统一 `Bearer <UPSTREAM_TOKEN>`）。
9. **历史回放接口** `GET {UPSTREAM_HISTORY_PATH}?pointId=&from=&to=&limit=` 的路径、字段名与单位（约定 `v` 为 V，等级由本系统按当前阈值重算；别名只需改 `normalizeHistory`），以及查询跨度/单次条数上限（当前 ≤ 3 年、≤ `HISTORY_MAX_ROWS`=5000）。

## 七、分支与提交规范

### 7.1 分支职责

| 分支 | 定位 | 来源 / 去向 | 直接提交 |
|---|---|---|---|
| `main` | 对外交付的稳定版本，第三方按此拉取或打包 | 只接受 `release/YYYY-MM` 合并 | 禁止 |
| `dev` | 日常集成分支，所有改动先落到 dev | 长期存在，月末拉出当月 release | 允许 |
| `release/YYYY-MM` | 当月迭代/交付分支，如 `release/2026-12` | 从 `dev` 拉出，验收后合并回 `main`，可打 `vYYYY.MM.x` 标签 | 仅修复缺陷 |
| `feature/<功能名>` | 单个较大功能的短生命周期分支（可选） | 从 `dev` 拉出，完成后合并回 `dev` 并删除 | 允许 |

**当前分支状态（2026-12）**：`main` = `a7fd417`（首版 + 点位详情 + 三项调整的混合提交，已发布，保持不动）；`release/2026-12` 基于 `8a4a1c6` 把该混合提交拆成 3 个功能提交（`147c793` / `d15101e` / `01d136e`），**文件树与 `main` 完全一致，仅历史更细**；`dev` 在 `release/2026-12` 之上追加本规范章节。两组历史内容等价、SHA 不同，后续用普通 `merge` 汇合即可，**禁止对已发布的 `main` 做 rebase / force push**。

### 7.2 提交粒度：一次提交只做一件事

- 一个功能 = 一个提交：该功能涉及的前端组件、后端接口、类型定义、冒烟断言与文档说明**一起提交**，保证每个提交都能独立通过 `tsc` / `build` / `smoke`。
- 互不相关的功能不得合并提交；若已误混，在**未发布分支**上按功能拆成多个提交后再合并。
- 本轮拆分即为范例：`feat(ui)` 静电压 V 口径 → `feat(overview)` 左列双 KPI → `fix(link-config)` 弹窗滚动，三个提交各自可独立回退。
- 纯文档、纯格式、纯依赖变更单独用 `docs` / `style` / `chore`，不与功能代码混提。

### 7.3 提交信息格式

```
<type>(<scope>): <一句话说明>

- 分点说明「做了什么 / 为什么」，不写空话
```

`type`：`feat` / `fix` / `docs` / `refactor` / `test` / `chore` / `perf`；`scope` 常用 `ui`、`overview`、`point-detail`、`link-config`、`auth`、`upstream`、`api`、`deploy`、`smoke`。

### 7.4 日常流程

1. 在 `dev`（或 `feature/<功能名>`）按功能提交；`.env`、`backend/data/`、构建产物不入库。
2. 提交前后端类型检查与构建、冒烟测试：`cd backend && npm run build && SMOKE_PASSWORD=... npm run smoke`、`cd frontend && npx tsc --noEmit && npm run build`。
3. 当月验收前由 `dev` 拉出 / 更新 `release/YYYY-MM`，只补缺陷修复；验收通过合并回 `main`。
4. 推送：`git push origin dev`、`git push origin release/YYYY-MM`；`main` 只在合并后推送。

