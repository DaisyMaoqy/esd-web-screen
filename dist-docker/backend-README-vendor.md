# ESD 静电监控大屏 —— 后端服务

Node 22 + TypeScript + Express 的 REST/SSE 服务：聚合第三方数据源（HTTP 或 MQTT），对外提供大屏所需的快照、点位详情、历史回放、告警记录、风机控制与审计接口。

前端是独立的静态站点（Nginx 托管），通过 `/api/v1` 反向代理到本服务；本服务不托管前端页面。

## 1. 环境要求

- Node.js **22**（镜像基于 `node:22-alpine`；`package.json` 的 `engines` 已声明）
- 可写的 `DATA_DIR`（默认 `./data`）
- 若要接第三方 MQTT：能访问 Broker 的 1883（或 TLS 端口）
- 若要接 MySQL 8.0：可用的库与建表权限

## 2. 构建与启动

### 2.1 生产 Docker 部署

| 项目 | 生产配置 |
| --- | --- |
| 服务器源码目录 | `/data/gdProjects/esd-web-screen/backend` |
| 容器与镜像 | `esd-web-screen-backend` / `esd-web-screen-backend:1.0.0` |
| Docker 网络 | `guangdong-net` |
| HTTP 端口 | 宿主机 `10002` → 容器 `3000` |
| 源码挂载 | 宿主机源码目录 → `/workspace/backend`，只读 |
| 数据挂载 | `esd-web-screen-data` → `/app/data` |
| 上游连接 | MySQL `your-mysql-container:3306/esd-monitor`，MQTT `emqx:1883` |

把后端源码目录的全部内容上传到服务器，包括 `.dockerignore` 和已配置的 `.env`。在服务器上确认网络成员并编辑配置。

```bash
cd /data/gdProjects/esd-web-screen/backend
docker network inspect guangdong-net --format '{{range .Containers}}{{println .Name}}{{end}}'
vi .env
```

网络成员应包含 `emqx` 和 `your-mysql-container`。若 MySQL 容器尚未加入，执行 `docker network connect guangdong-net your-mysql-container`。

`.env` 中 `HOST_PORT=10002` 供下方部署命令映射宿主机端口，`PORT=3000` 是容器内监听端口。保留 `NODE_ENV=production`、`DATA_DIR=/app/data`、`UPSTREAM_MODE=mqtt` 和 `DB_DRIVER=mysql`。填写 `DATABASE_URL` 中的 MySQL 密码和 `MQTT_PASSWORD`，核对现场设备编号 `MQTT_MACHINE_ID`。`CORS_ORIGIN` 填前端页面实际访问地址。

首次部署或从旧启动命令切换时，执行下面的命令。**源码更新后必须重建镜像**（容器只挂载 `.env`，业务代码来自镜像里的 `dist/`，传源码不会生效）。

```bash
(
  set -e
  cd /data/gdProjects/esd-web-screen/backend
  image=esd-web-screen-backend:1.0.0
  host_port="$(sed -n 's/^HOST_PORT=//p' .env)"
  test -n "$host_port"
  # 每次部署都重建：镜像层缓存命中也只要几秒，不能因为镜像已存在就跳过（否则会一直跑旧代码）
  docker build -t "$image" .
  # 重建后自检代码版本：两个数都应 > 0，为 0 说明还在跑旧镜像
  docker run --rm --entrypoint sh "$image" -c \
    "grep -c cookieSecure dist/middleware/auth.js || true; grep -c ioMeta dist/upstream/mqtt.js || true"
  node_gid="$(docker run --rm --entrypoint id "$image" -g)"
  chgrp "$node_gid" .env
  chmod 640 .env

  if docker container inspect esd-web-screen-backend >/dev/null 2>&1; then
    docker stop -t 15 esd-web-screen-backend
    docker rm esd-web-screen-backend
  fi

  docker run -d \
    --name esd-web-screen-backend \
    --network guangdong-net \
    --mount type=bind,source=/data/gdProjects/esd-web-screen/backend,target=/workspace/backend,readonly \
    --mount type=volume,source=esd-web-screen-data,target=/app/data \
    -p "${host_port}:3000" \
    --restart unless-stopped \
    --stop-timeout 15 \
    "$image" node --env-file=/workspace/backend/.env /app/dist/index.js
)
```

Node 每次启动都会读取挂载目录中的 `.env`。修改应用配置后，确保容器的运行组仍能读取文件，再重启后台。

```bash
docker restart esd-web-screen-backend
```

调整宿主机端口发布或容器挂载时，重新执行部署命令。更新源码时，在服务器源码目录执行 `docker build -t esd-web-screen-backend:1.0.0 .`，再重新执行部署命令。运行数据保存在 `esd-web-screen-data` 卷。

```bash
docker port esd-web-screen-backend 3000/tcp
docker logs --tail 100 esd-web-screen-backend
curl -fsS http://127.0.0.1:10002/api/v1/health
curl -fsS http://127.0.0.1:10002/api/v1/ready
```

验收时确认 `/ready` 返回 `data.ready=true`、`data.driver=MysqlStore` 和 `data.upstreamDetail.connected=true`。从 Docker 网络外通过服务器地址的 `10002` 端口访问。如果前端 Nginx 容器也加入了 `guangdong-net`，其 `API_UPSTREAM` 填 `esd-web-screen-backend:3000`。公网使用时通过 HTTPS 反代，并按第 5.5 节配置 JWT 鉴权。

### 2.2 本机源码启动

```bash
npm ci
npm run build
node --env-file=.env dist/index.js
```

开发态可以执行 `npm run dev`。源码部署可参考 `.env.example`，本机直跑时将 `DATA_DIR` 设为可写目录，如 `./data`。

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

源码直接启动后用下列命令自检。Docker 部署的宿主机验收端口为 `10002`，见第 2.1 节。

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

1. **改了 `.env` 不见效**：确认容器启动命令包含 `node --env-file=/workspace/backend/.env`，配置文件对容器运行组可读，然后重启容器。
2. **启动即退出并打印 `[FATAL] 环境变量校验失败`**：这是设计如此——例如 `UPSTREAM_MODE=mqtt` 但没给 `MQTT_URL`，宁可拒绝启动也不带病上线。按提示补变量即可。
3. **`DATA_DIR` 不可写**：memory 驱动会退到系统临时目录（重启即丢），mqtt 模式干脆起不来。生产务必给可写路径。
4. **大屏能打开但页面空白/接口 401**：多数是前端 Nginx 的反代目标没指到本服务，或 `CORS_ORIGIN` 与前端域名不一致。
5. **历史回放只有最近一段**：mqtt 模式的历史是进程内环形缓冲（`MQTT_HISTORY_MAX`），重启清空；长期历史需第三方落库后另行接入。

