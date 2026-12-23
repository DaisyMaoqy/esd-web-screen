# 开发机本地运行与打包构建

面向**自己这台开发机**的环境准备、运行与构建步骤。第三方部署机的上线运维请看 `docs/DEPLOY.md`。

## 一、前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Windows 10 专业版 19045（2004/21H2 及以上）或 Windows 11 | 低于 2004 不支持 `wsl --install` 一键安装 |
| 硬件虚拟化 | BIOS/UEFI 内 Intel VT-x 或 AMD-V 已开启 | 未开启时 `wsl` 会报虚拟化相关错误 |
| WSL 2 | 已安装并设为默认版本 | Docker Desktop 的 Linux 容器后端 |
| Docker Engine + Compose v2 | 已安装并可连通 daemon | 双容器编排必需 |
| Node.js | 22.x（镜像基线为 `node:22-alpine`） | 仅方式 B 直接跑源码时需要 |

## 二、安装 Docker Desktop（Windows）

安装过程需要管理员权限并会重启，请本人操作。

```powershell
# 1) 管理员 PowerShell：安装 WSL 2（同时启用「虚拟机平台」与「适用于 Linux 的 Windows 子系统」）
wsl --install

# 2) 重启电脑后，更新内核并确认版本为 2
wsl --update
wsl -l -v          # VERSION 列必须是 2；否则执行 wsl --set-version <发行版> 2

# 3) 从官网下载 Docker Desktop for Windows 安装包，安装时勾选 "Use WSL 2 instead of Hyper-V"

# 4) 首次启动 Docker Desktop，Settings → Resources → WSL Integration 打开对默认发行版的集成

# 5) 验证
docker version
docker compose version
```

若 `wsl --install` 报虚拟化未启用，进 BIOS 打开 VT-x / AMD-V 后重试。

## 三、本地运行

### 方式 A：Docker 一键起（推荐，前后端 + Nginx 全齐）

```powershell
cd E:\mqy\git\esd-web-screen
copy .env.example .env
notepad .env        # 至少改下面「环境变量最小集」中标红的三项

docker compose up -d --build
start http://localhost:8080

docker compose logs -f backend    # 跟踪日志
docker compose restart backend    # 配置变更后重启
docker compose down               # 下线（数据卷 esd-data 保留）
```

数据卷 `esd-data`（容器内 `/app/data`）里是运行期文件：`mqtt-params.json`（MQTT 模式下的工艺参数权威源）、`esd-store.json`（`DB_DRIVER=memory` 时的用户/告警/审计/采样历史）、`mqtt-raw.log*`（报文留痕，默认生产不写）。`docker compose down` 保留卷，`down -v` 才会删。

### 方式 B：不装 Docker，直接跑源码

适合只想快速验证前端样式或后端逻辑。需开两个终端。

终端 1 —— 后端：

```powershell
cd E:\mqy\git\esd-web-screen\backend
npm.cmd install
npm.cmd run build          # 或开发模式： npm.cmd run dev （tsx watch，免编译）

$env:ADMIN_PASSWORD='Es@dmin2026'
$env:VIEWER_PASSWORD='View@Screen2026'
$env:JWT_ACCESS_SECRET='<32 位以上随机串>'
$env:DB_DRIVER='memory'
$env:UPSTREAM_MODE='mock'
$env:DATA_DIR='E:\mqy\git\esd-web-screen\backend\data'
$env:PORT='3000'
$env:CORS_ORIGIN='http://localhost:5173'
node dist\index.js
```

> 懒人版：仓库根双击 `dev-start.bat`（mock）/ `dev-start-mqtt.bat`（实机 MQTT，读 `backend\.env.live`）即可，两个脚本会自动注入上面这组变量；行为与注意事项见根 `README.md` 第四节。

终端 2 —— 前端：

```powershell
cd E:\mqy\git\esd-web-screen\frontend
npm.cmd install
npm.cmd run dev            # http://localhost:5173，Vite 代理 /api → 3000
```

### 环境变量最小集（本地演示）

| 变量 | 是否必填 | 本地建议值 | 说明 |
|---|---|---|---|
| `ADMIN_PASSWORD` | **必填** | 任意 8 位以上 | 无默认值，缺失则启动即校验失败退出 |
| `JWT_ACCESS_SECRET` | **必填** | 32 位以上随机串 | 生成方式见 `docs/JWT-KEY-SETUP.md` |
| `JWT_REFRESH_SECRET` | 可省 | — | **当前代码未使用**（刷新令牌为服务端存储 + httpOnly Cookie），填了也无副作用，仅老配置兼容保留 |
| `VIEWER_USER` / `VIEWER_PASSWORD` | 可省 | 默认 `viewer` / `View@Screen2026` | 只读账号，有内置默认值便于本地直接跑 |
| `DB_DRIVER` | 可省 | `memory` | 生产用 `mysql` 并配 `DATABASE_URL`（PostgreSQL 驱动已移除） |
| `UPSTREAM_MODE` | 可省 | `mock` | 实机直连 Broker 用 `mqtt`；第三方若提供 HTTP 接口则用 `http` |
| `DATA_DIR` | 可省 | 任意可写目录 | `memory` 驱动落盘位置，容器内为 `/app/data`；MQTT 报文日志 `mqtt-raw.log` 也在这里 |
| `CORS_ORIGIN` | 可省 | `http://localhost:5173` | 方式 A 走 Nginx 同源，填 `http://localhost:8080` |
| `NODE_ENV` | 可省 | `development` | `production` 时禁用通配符 CORS，Cookie `secure` 生效，且 MQTT 报文日志默认关闭 |

`ADMIN_USER` / `VIEWER_USER` 只在**首次播种**时生效，之后账号口令由「👥 用户管理」接管，改 `.env` 不会覆盖库中账号。

## 四、打包构建

### 4.1 源码级构建（产出静态产物）

```powershell
cd E:\mqy\git\esd-web-screen\frontend ; npm.cmd run build     # 先 tsc --noEmit 再 vite build → frontend/dist/
cd E:\mqy\git\esd-web-screen\backend  ; npm.cmd run build     # tsc 编译 → backend/dist/

# 类型检查（不产出文件）
cd frontend ; npm.cmd run typecheck
cd backend  ; npm.cmd run typecheck

# 前端产物本地预览
cd frontend ; npm.cmd run preview
```

`dist/` 已在 `.gitignore` 中，不入库。

### 4.2 镜像构建

两个 Dockerfile 的**构建上下文不同**，前端必须在仓库根执行，否则 COPY 路径找不到。

```powershell
cd E:\mqy\git\esd-web-screen

# 分别构建
docker build -f backend/Dockerfile -t esd-web-screen-backend:1.0.0 backend
docker build -f deploy/frontend.Dockerfile -t esd-web-screen-frontend:1.0.0 .

# 或按编排一次构建两个（沿用 docker-compose.yml 里的 image 名与 tag）
docker compose build
```

镜像规格：

| 镜像 | 基线 | 说明 |
|---|---|---|
| `esd-web-screen-backend:1.0.0` | `node:22-alpine` | 多阶段：`npm ci` → `tsc` → `npm prune --omit=dev`；非 root 用户运行，EXPOSE 3000 |
| `esd-web-screen-frontend:1.0.0` | `nginx:1.27-alpine` | 多阶段：`vite build` → Nginx 托管静态并反代 `/api/`；EXPOSE 80 |

### 4.3 离线交付（目标机不联网）

内网隔离环境无法拉基础镜像时，本机导出镜像包随源码一起交付：

```powershell
# 本机导出：tar 是源件；再用它的内容文件重打成同名 zip 当发送件，两份都留着
docker save esd-web-screen-backend:1.0.0 esd-web-screen-frontend:1.0.0 -o esd-web-screen-images.tar
powershell -ExecutionPolicy Bypass -File scripts\tar-to-zip.ps1 -Tar .\esd-web-screen-images.tar -Zip .\esd-web-screen-images.zip

# 目标机：直接 load tar；只拿到 zip 就先还原成 tar
Expand-Archive -LiteralPath esd-web-screen-images.zip -DestinationPath img
tar -cf esd-web-screen-images.tar -C img .
docker load -i esd-web-screen-images.tar
```

目标机上仍需拷贝源码目录（**不含 `node_modules` / `dist` / `.env`**，因为 `docker-compose.yml` 里前端 `context: .` 要 COPY `deploy/nginx.conf`），再 `copy .env.example .env` 改配置后 `docker compose up -d`（不加 `--build` 即复用已 load 的镜像）。

## 五、Windows / PowerShell 注意事项

1. **`npm` 直接执行可能被拦**：若报「无法加载文件 …npm.ps1，因为在此系统上禁止运行脚本」，改用 `npm.cmd` / `npx.cmd`，或按团队规范放开执行策略。**不建议**用 `-ExecutionPolicy Bypass` 临时绕过。
2. **PowerShell 5.1 语法**：不支持 `&&` / `||` / `??`，命令串联用 `;` 或 `if ($?) { ... }`。
3. **环境变量作用域**：`$env:XX='...'` 只对当前终端会话有效，换窗口需重新设置。
4. **`.env` 不入库**：已在 `.gitignore`，切勿提交真实密钥；密钥轮换见 `docs/JWT-KEY-SETUP.md`。
5. **仓库里的 `.bat` 必须整份纯 ASCII + CRLF**：cmd 按块读批处理时会在 UTF-8 多字节字符边界错位切行，中文注释会让双击后满屏 `'xxx' 不是内部或外部命令`。改 `dev-start.bat` / `dev-start-mqtt.bat` 时提示语保持英文。
6. **启动前自动清理残留**：两个启动脚本会先跑 `scripts/kill-dev-ports.ps1`，只结束命令行里带本仓库路径的 `node`/`cmd` 与标题为 `ESD-Backend-3000` / `ESD-Frontend-5173` 的空窗口；别的程序占用 3000/5173 时只报告不杀。该脚本必须存成 **UTF-8 带 BOM**（PowerShell 5.1 读无 BOM 会把中文当 ANSI 乱码）。
