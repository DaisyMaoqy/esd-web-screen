# ESD 网页大屏 — Docker 离线交付包

用于**无源码、无 Node 环境**的目标机部署，仅含编译后的运行镜像。

## 包内文件

| 文件 | 说明 |
|---|---|
| `esd-web-screen-images-YYYYMMDDHHMMSS.tar` | 离线镜像（约 85MB），`docker save` 原包，含前端 Nginx 镜像 + 后端 Node 镜像；**`docker load` 直接用这个** |
| `esd-web-screen-images-YYYYMMDDHHMMSS.zip` | 同一个 tar 的 zip 版：由 tar 的**内容文件**（`index.json` / `manifest.json` / `blobs/…`）重打包，发送用；只拿到 zip 时按下面第 2 步还原成 tar。文件名带构建时间戳，历史包保留不覆盖 |
| `docker-compose.yml` | 离线部署专用编排（已移除 build 段，只加载预构建镜像） |
| `.env.demo` | **演示配置**：密码/JWT 密钥已填好固定演示值，开箱即用（非生产） |
| `.env.example` | 空白模板，生产部署用，需自行填写全部密钥 |
| `README.md` | 本说明 |

**关于源码**：镜像内是前端编译后的静态产物（`dist`）和后端编译后的 JS，前端 `.tsx` / 后端 `.ts` 业务源码均未进入镜像；包内也不含 `.git`、`.env`。第三方拿到后可直接运行，但拿不到源码。

## 部署步骤（目标机只需 Docker + Compose）

1. 将本目录所有文件拷到目标机同一文件夹。

2. 载入镜像（拿到的是 zip 就先还原成 tar，包里也有现成的 tar）：
   ```powershell
   Expand-Archive -LiteralPath esd-web-screen-images-YYYYMMDDHHMMSS.zip -DestinationPath img   # 只拿到 zip 时
   tar -cf esd-web-screen-images-YYYYMMDDHHMMSS.tar -C img .
   docker load -i esd-web-screen-images-YYYYMMDDHHMMSS.tar
   ```
   （把 `YYYYMMDDHHMMSS` 换成实际文件名的时间戳，如 `esd-web-screen-images-20261222170440`；只拷最新时间戳的那个包。Linux 用 `unzip`，Windows 也可直接右键「全部解压缩」）
   验证：`docker images` 应看到 `esd-web-screen-frontend:1.0.0` 和 `esd-web-screen-backend:1.0.0`。

3. 生成配置，二选一：

   **（A）演示 / 内网试跑 —— 开箱即用**
   ```powershell
   copy .env.demo .env
   ```
   已填好演示账号与密钥，直接跳到第 4 步。演示账号：`admin / Admin@Demo2026`、`viewer / Viewer@Demo2026`。

   **（B）正式交付 —— 自己填密钥**
   ```powershell
   copy .env.example .env
   ```
   编辑 `.env`，**至少修改以下项**，否则后端启动校验不通过：
   - `ADMIN_PASSWORD`（≥8 位）
   - `VIEWER_PASSWORD`（≥8 位，不要用模板占位值）
   - `JWT_ACCESS_SECRET`（≥32 位随机值，可用 `openssl rand -hex 32` 生成）；`JWT_REFRESH_SECRET` 已改为可选，无需填写
   - `CORS_ORIGIN` 改为目标机访问地址，如 `http://192.168.1.10:8080`
   - `HTTP_PORT`：对外端口，默认 8080
   - `API_UPSTREAM`：前端 nginx 反代的后端地址，默认 `backend:3000`（本 compose 内的后端服务）。**后端不在本 compose 里时必改**，见下节

## 后端不在本 compose 时（如后端由第三方按源码自行部署）

前端镜像里的 nginx 反代目标由环境变量 `API_UPSTREAM` 决定，**不需要重新构建镜像**：

```powershell
# 方式一：改 .env
API_UPSTREAM=10.20.30.40:3000      # 形如 主机:端口，不要带 http://

# 方式二：临时覆盖
docker compose up -d -e API_UPSTREAM=10.20.30.40:3000 frontend
```

注意两点：

1. **地址在容器启动时解析**：nginx 启动即解析该主机名，写错或不可达会直接启动失败（日志 `host not found in upstream`），不会静默 502；
2. 后端若不在同一 docker 网络，用**目标机 IP:端口**，别用容器名。

4. 启动：
   ```powershell
   docker compose up -d
   ```

5. 访问与验收：
   - 大屏：`http://<目标机IP>:8080/`
   - 健康检查：`http://<目标机IP>:8080/api/v1/health`，返回 `{"code":0,"message":"ok"}` 即正常

## 数据源配置

默认 `UPSTREAM_MODE=mock`、`DB_DRIVER=memory`，无需外部依赖即可演示。接真实环境时：
- `UPSTREAM_MODE=http`，并填写 `UPSTREAM_BASE_URL`、`UPSTREAM_TOKEN` 及各接口路径；
- `UPSTREAM_MODE=mqtt`，直连第三方 MQTT Broker：至少填 `MQTT_URL`、`MQTT_USERNAME`、`MQTT_PASSWORD`、`MQTT_MACHINE_ID`，其余 `MQTT_*` 见 `.env.example`；工艺阈值不在 env 里，而是落在 `DATA_DIR/mqtt-params.json`（首次启动自动生成默认种子，之后可从「配置」弹窗改）；
- `DB_DRIVER=mysql`，并把 `DATABASE_URL` 指向第三方 MySQL 8.0（推荐；第三方已确认用 MySQL）：
  ```ini
  DB_DRIVER=mysql
  DATABASE_URL=mysql://USER:PASSWORD@DB_HOST:3306/esd_screen
  ```
  首次启动自动建库建表（账号需具备 CREATE 权限），只建本系统自有表：`app_user` / `refresh_token` / `command_audit` / `alarm_event` / `sensor_history` / `acq_*` / `fan_config` / `global_config`，**不动第三方业务数据**；
- PostgreSQL 驱动已移除：第三方确认用 MySQL 8.0，只保留 `mysql` 与 `memory` 两种驱动。

## 数据卷里的文件（`esd-data` → 容器内 `/app/data`）

| 文件 | 说明 |
|---|---|
| `mqtt-params.json` | `UPSTREAM_MODE=mqtt` 时的工艺参数权威源（阈值/风机/链路点位），首次启动写默认种子，之后从「配置」「链路配置」弹窗改 |
| `esd-store.json` | `DB_DRIVER=memory` 时的用户/令牌/告警/审计/采样历史 |
| `mqtt-raw.log*` | **MQTT 原始报文留痕**（JSONL，按 20MB 轮转保留 5 份） |

关于报文留痕：`MQTT_RAW_LOG=auto` 默认在 `NODE_ENV=production` 下**关闭**，避免长期占盘。现场需要追溯「第三方当时发了什么」时：

```ini
MQTT_RAW_LOG=on            # 打开
MQTT_RAW_LOG_KEEP=5        # 保留份数（可选）
```

`docker compose restart backend` 后生效，日志在数据卷里；不登服务器查看最近报文：

```powershell
curl.exe -H "Authorization: Bearer <管理员令牌>" "http://<目标机IP>:8080/api/v1/diagnostics/mqtt-raw?lines=200"
```

取令牌：`POST /api/v1/auth/login`（body `{"username":"admin","password":"..."}`）返回 `data.accessToken`。

## 安全提醒

- `.env.demo` 里的口令和 JWT 密钥是**固定演示值**，只用于内网试跑；任何对外/正式环境都必须改用 `.env.example` 并换成自己的随机密钥，否则他人可用已知密钥伪造管理员令牌。
- 后端镜像内置了只读账号 `viewer` 的兜底口令，正式环境务必在 `.env` 中显式设置 `VIEWER_PASSWORD` 覆盖它。
- `.env` 含密钥，请勿随包转发或提交到版本库。

## 常用命令

```powershell
docker compose ps                  # 查看状态
docker compose logs -f backend     # 后端日志
docker compose restart             # 重启
docker compose down                # 停止（保留数据卷）
docker compose down -v             # 停止并删除数据卷
```

