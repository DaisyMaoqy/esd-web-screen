# ESD 静电监控大屏 —— 后端服务

Node 22 + TypeScript + Express 的 REST/SSE 服务：聚合第三方数据源（HTTP 或 MQTT），对外提供大屏所需的快照、点位详情、历史回放、告警记录、风机控制与审计接口。

前端是独立的静态站点（Nginx 托管），通过 `/api/v1` 反向代理到本服务；本服务不托管前端页面。

## 1. 环境要求

- Node.js **22**（镜像基于 `node:22-alpine`；`package.json` 的 `engines` 已声明）
- 可写的 `DATA_DIR`（默认 `./data`）
- 若要接第三方 MQTT：能访问 Broker 的 1883（或 TLS 端口）
- 若要接 MySQL 8.0：可用的库与建表权限

## 2. 构建与启动

```bash
npm ci            # 或 npm install
npm run build     # tsc → dist/
node dist/index.js
```

开发态：`npm run dev`（tsx watch，热重载）。

也可用自带 Dockerfile 构建镜像（多阶段构建，最终镜像只含 `dist` + 生产依赖）：

```bash
docker build -t esd-web-screen-backend:1.0.0 .
```

> **本服务不读取 `.env` 文件**，配置全部来自进程环境变量。请用 `--env-file`、systemd `EnvironmentFile=` 或自行 `dotenv` 预加载注入。模板见 `.env.example`。

## 3. 必改参数

完整清单见 `.env.example`，上线前至少确认这几项：

| 变量 | 说明 |
| --- | --- |
| `UPSTREAM_MODE` | `mock` / `http` / `mqtt`。默认 `mock` 是假数据，接真实设备必须改 |
| `MQTT_URL`、`MQTT_USERNAME`、`MQTT_PASSWORD` | mqtt 模式必填；`MQTT_URL` 必须以 `mqtt://` 或 `mqtts://` 开头 |
| `MQTT_MACHINE_ID`、`MQTT_TOPIC_DATA`、`MQTT_TOPIC_COMMAND` | 决定收哪台设备、哪个主题 |
| `MQTT_VOLTAGE_FIELD`、`MQTT_VOLTAGE_SCALE` | 电压取哪个字段；对方若以 kV 上报，`SCALE=1000` |
| `DATA_DIR` | 必须可写；工艺阈值文件 `mqtt-params.json` 也在这里 |
| `CORS_ORIGIN` | 填前端实际访问地址（域:端口），生产禁止 `*` |
| `AUTH_MODE` | `static`（默认，固定账密 admin/admin123、viewer/viewer123，不签发 JWT、不读写用户表）／`jwt`（账号入库、签发 JWT） |
| `STATIC_ADMIN_TOKEN`、`STATIC_VIEWER_TOKEN` | static 模式的 Bearer 令牌，≥16 位且两者不同；生产建议换掉默认值 |
| `ADMIN_PASSWORD`、`VIEWER_PASSWORD`、`JWT_ACCESS_SECRET` | **仅 `AUTH_MODE=jwt` 必填**，必须换成自己的随机值；static 模式留空 |
| `DB_DRIVER` | `memory`（JSON 落 `DATA_DIR`，默认）／`mysql`（第三方 MySQL 8.0，正式形态） |

## 4. 数据目录说明

```
DATA_DIR/
├── esd-store.json       # memory 驱动的全部元数据（用户/令牌/审计/告警/链路/风机配置）
└── mqtt-params.json     # mqtt 模式的工艺阈值（首次启动生成默认种子 200/600/1300）
```

- 两个文件都是**原子写**（先写 `.tmp` 再 rename），进程被 kill 不会写坏；
- `mqtt-params.json` 损坏时自动回落到默认种子，不阻塞启动；
- 迁移到新机器：直接拷这两个文件即可。

## 5. 数据库

| 驱动 | 行为 |
| --- | --- |
| `memory`（默认） | 元数据落 `DATA_DIR/esd-store.json`，单实例足够 |
| `mysql` | 用 `mysql2` 连接 `DATABASE_URL=mysql://user:pass@host:3306/db`，首次启动自动建库（库不存在时）+ 执行 `src/db/migrations/*.mysql.sql` 建表；账号需具备 CREATE 权限 |

MySQL 侧几个约定：

- 时间列统一 `DATETIME(3)`，连接按 **UTC** 读写，SQL 里取「现在」用 `UTC_TIMESTAMP(3)`，不受服务器时区影响；
- 布尔列是 `TINYINT(1)`（读回 1/0 转布尔）；JSON 列是 `JSON`，驱动会解析成对象（**键序会被 MySQL 重排，不要依赖键序**）；
- 刷新令牌的「取用即删」用事务内 `SELECT ... FOR UPDATE` + `DELETE` 实现；
- 迁移用 `CREATE TABLE IF NOT EXISTS` + 索引内联建表（MySQL 不支持 `CREATE INDEX IF NOT EXISTS`），可重复执行。

## 5.5 鉴权模式

| 模式 | 账号来源 | 令牌 | 用户管理接口 |
| --- | --- | --- | --- |
| `static`（默认） | 写死在 `src/modules/auth/staticAuth.ts`：`admin/admin123`、`viewer/viewer123` | 登录返回固定不透明串（`STATIC_ADMIN_TOKEN` / `STATIC_VIEWER_TOKEN`），按 Bearer 校验，不验签不查库 | 列表返回两条固定账号；新增/改角色/停用/改密/删除一律 `409` 并提示切 `AUTH_MODE=jwt` |
| `jwt` | 首次启动由 `ADMIN_*` / `VIEWER_*` 播种进数据库，之后在「用户管理」维护 | 签发 JWT，刷新走 httpOnly cookie | 完整增删改查 |

两种模式都保留：登录写 httpOnly 刷新 cookie、`/auth/refresh`、`/auth/logout`、停用账号立即失效（jwt 模式）。
前端不关心模式，只调 `/auth/login` 拿 `accessToken` + `role`。

> 静态模式适合内网演示/交付初期：**改密码要先改代码**，这是有意的取舍——后续把 `AUTH_MODE` 切到 `jwt` 并配好 `DATABASE_URL`，登录即走数据库账号，前端不用动。

注意：迁移 SQL 不会被 `tsc` 复制进 `dist/`。代码里做了兜底——先在 `dist/db/migrations` 找，找不到再回退到 `<工作目录>/src/db/migrations`，所以**从项目根目录启动 `node dist/index.js` 即可**；自带 Dockerfile 已把 `src/db/migrations` 显式复制到 `dist/db/migrations`。

## 6. 验收

```bash
curl http://127.0.0.1:3000/api/v1/health   # {"code":0,"message":"ok",...}
curl http://127.0.0.1:3000/api/v1/ready    # data.upstream 应为 mock/http/mqtt，ready=true
```

`/api/v1/ready` 里还能看到 `driver`（MemoryStore / MysqlStore）与最近一次取数时间，排查数据源问题先看它。

## 7. 自检脚本（可选，需要 devDependencies）

```bash
npm run smoke             # 全链路冒烟（默认不覆盖鉴权用例；SMOKE_PASSWORD=<管理员口令> 可覆盖）
npm run test:mqtt         # MQTT 适配器单测（内置 aedes 本地 Broker）
npm run test:mqtt:e2e     # 起真实进程 + 本地 Broker 的端到端
npm run test:mqtt:params  # 工艺参数持久化
npm run test:mqtt:command # 风机 DO 写命令（回执/拒绝/超时/反向接线，17 项）
npm run test:mysql        # MySQL 驱动全契约（需自备 MySQL 8.0，见下方 MYSQL_TEST_URL）
```

这些脚本会占用 18831/18833/18834/18835/3100 等本地端口，且 `aedes` 只是 devDependency——生产镜像里没有，不必也不需要跑。

## 7.5 风机控制的 MQTT 写命令

第三方协议原稿只有读方向，**写 DO 的协议由我方自定为 v1**，完整约定见 `docs/风机DO写命令协议-v1.md`（随源码交付）。要点：

- 发布 `analogIoWrite`（`MQTT_CMD_WRITE_MSGTYPE`）到命令主题，等 `analogIoWriteRet`（`MQTT_CMD_WRITE_ACK_MSGTYPE`）回执，超时 `MQTT_COMMAND_TIMEOUT_MS`（默认 3000ms）；
- 只有收到 `success:true` 才算下发成功；拒绝与超时都返回 `accepted:false`，接口层报「风机控制未执行：<原因>」，**绝不假装成功**；
- 风机真实工况始终以设备每 200ms 回传的 `AnalogIoState` 为准，回执只代表网关已受理；
- 对方网关若用自己的 `msgType`/错误码，改这两个 env 即可，不用改代码。

`test:mysql` 需要真实 MySQL（会建库、跑迁移、再删库），连接串用环境变量传入，默认 `mysql://root@127.0.0.1:13306/esd_screen_test`：

```bash
MYSQL_TEST_URL="mysql://root@127.0.0.1:13306/esd_screen_test" npm run test:mysql   # 54 项
```

## 7.6 MQTT 原始报文日志（溯源用）

现场排查经常需要知道「第三方那一刻到底发了什么」，所以除了应用日志，还会把**收发原始报文**逐条落盘：

- 文件：`$DATA_DIR/mqtt-raw.log`（默认 `backend/data/mqtt-raw.log`，已在 `.gitignore` 内），JSONL，一行一条；
- 字段：`{ts, dir, topic, qos, retain, msgType, bytes, payload}`，`dir` 为 `in`（收）/`out`（发）/`sys`（连接、订阅、重连、断开、错误事件）；
- **先落盘再解析**：不是 JSON、`msgType` 未知也能回溯到原样字节；二进制报文（非法 UTF-8）自动转 base64 并带 `encoding:"base64"`；
- 写入方式：追加 + 批量（300ms 或 64KB 刷一次），不影响采集节奏；队列积压超 5000 条只丢弃并计数，不阻塞数据链路；
- 轮转：单文件超 `MQTT_RAW_LOG_MAX_BYTES`（默认 20MB，约 2 小时报文量）即转出 `.1/.2…`，保留 `MQTT_RAW_LOG_KEEP`（默认 5）份，磁盘占用有上限；
- 开关：`MQTT_RAW_LOG=auto`（默认，非 production 自动开、production 关）/ `on` / `off`；单条超 `MQTT_RAW_LOG_MAX_PAYLOAD`（默认 4096 字节）截断并标 `truncated`。

不登服务器也能看最近报文（仅管理员）：

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" "http://127.0.0.1:3000/api/v1/diagnostics/mqtt-raw?lines=200"
# → { enabled, file, writtenBytes, dropped, lines: ["<原始 JSONL 行>", ...] }（只读文件尾部 256KB）
```

自检（不连 Broker，验证落盘/截断/轮转/tail/base64）：`npm run test:rawlog`

## 8. 常见坑

1. **改了 `.env` 不见效**：本服务不读 `.env` 文件，确认变量真的进了进程环境（`node -e "console.log(process.env.MQTT_URL)"`）。
2. **启动即退出并打印 `[FATAL] 环境变量校验失败`**：这是设计如此——例如 `UPSTREAM_MODE=mqtt` 但没给 `MQTT_URL`，宁可拒绝启动也不带病上线。按提示补变量即可。
3. **`DATA_DIR` 不可写**：memory 驱动会退到系统临时目录（重启即丢），mqtt 模式干脆起不来。生产务必给可写路径。
4. **大屏能打开但页面空白/接口 401**：多数是前端 Nginx 的反代目标没指到本服务，或 `CORS_ORIGIN` 与前端域名不一致。
5. **历史回放只有最近一段**：mqtt 模式的历史是进程内环形缓冲（`MQTT_HISTORY_MAX`），重启清空；长期历史需第三方落库后另行接入。

