# 第三方部署与运维手册

## 一、前置条件

- 部署机安装 Docker 与 Docker Compose v2。开发机环境准备、本机镜像构建与离线镜像包交付见 `docs/DEV-LOCAL.md`。
- 已获得：第三方数据/参数接口地址与令牌、第三方数据库地址、对外域名、管理员初始口令与两个随机 JWT 密钥。

## 二、部署步骤

```bash
# 1. 将整个 esd-web-screen 目录拷贝到部署机（不含 node_modules / dist / .env）
# 2. 生成配置
cp .env.example .env

# 3. 编辑 .env，至少修改：
#    ADMIN_USER / ADMIN_PASSWORD / JWT_ACCESS_SECRET / JWT_REFRESH_SECRET
#                                        （首次启动播种管理员，生产用 32 位以上随机串）
#    VIEWER_USER / VIEWER_PASSWORD
#                                        （首次启动播种只读账号；不配置则用内置默认口令，生产必须显式覆盖）
#    CORS_ORIGIN          = https://<对外域名>
#    UPSTREAM_MODE        = http
#    UPSTREAM_BASE_URL / UPSTREAM_TOKEN / UPSTREAM_*_PATH
#    UPSTREAM_HISTORY_PATH     （点位详情「历史回放」接口，默认 /monitor/history）
#    UPSTREAM_PARAMS_PATH / UPSTREAM_PARAMS_WRITE / UPSTREAM_PARAMS_TTL_MS
#    TREND_BUFFER_SIZE / HISTORY_MAX_ROWS
#        （实时趋势内存缓存容量与单次历史条数上限；趋势缓存不落库，重启重新累计）
#        （参数接口只提供读时设 UPSTREAM_PARAMS_WRITE=readonly；管理员编辑会返回明确提示）
#    DB_DRIVER            = mysql
#    DATABASE_URL         = mysql://<账号>:<口令>@<MySQL主机>:3306/<库名>
#    MQTT_RAW_LOG         = auto   （生产默认关；现场取证时改 on，排完改回）
#    HTTP_PORT            = 8080

# 4. 构建并启动
docker compose up -d --build

# 5. 自检
curl http://127.0.0.1:8080/healthz
curl http://127.0.0.1:8080/api/v1/ready
curl http://127.0.0.1:8080/api/v1/snapshot
curl http://127.0.0.1:8080/api/v1/params/state   # 参数来源/版本/可写状态
```

启动时按顺序执行幂等迁移 `001_init` / `002_acq_links` / `003_users`，无需手工建表。
`003_users` 建 `app_user`（用户/角色/口令哈希），首次启动由 `ADMIN_USER/ADMIN_PASSWORD` 与 `VIEWER_USER/VIEWER_PASSWORD` 按角色分别播种管理员与只读账号（某角色已存在则跳过，老库升级后自动补种 viewer）；之后账号在「👥 用户管理」维护，改 `.env` 不再覆盖库中口令。
001/002 的参数表仅作历史兼容占位，**不写入任何工艺参数**：全局阈值、风机阈值与继电器、链路点位一律走 `GET/PUT {UPSTREAM_PARAMS_PATH}`。

浏览器访问 `http(s)://<域名>:8080/` 即为大屏；Nginx 把 `/api/` 反代到 `backend:3000`，SSE 已关闭代理缓冲。

### 离线部署（目标机无法访问镜像仓库）

部署机拉不到 `node:22-alpine` / `nginx:1.27-alpine` 等基础镜像时，在有网机器构建好镜像随源码一起交付：

```bash
# 有网机器：构建并导出（前端 context 是仓库根，必须在该目录执行）
docker build -f backend/Dockerfile -t esd-web-screen-backend:1.0.0 backend
docker build -f deploy/frontend.Dockerfile -t esd-web-screen-frontend:1.0.0 .
docker save esd-web-screen-backend:1.0.0 esd-web-screen-frontend:1.0.0 -o esd-web-screen-images.tar
# tar 是源件（docker load 只认它），再用它的内容文件重打成同名 zip 当发送件
powershell -ExecutionPolicy Bypass -File scripts/tar-to-zip.ps1 -Tar esd-web-screen-images.tar -Zip esd-web-screen-images.zip

# 部署机：直接 load tar；只拿到 zip 就先还原成 tar
Expand-Archive -LiteralPath esd-web-screen-images.zip -DestinationPath img
tar -cf esd-web-screen-images.tar -C img .
docker load -i esd-web-screen-images.tar

# 部署机：仍需源码目录（compose 里前端 context: . 要 COPY deploy/nginx.conf），
# 但可不含 node_modules / dist / .env；配置好 .env 后不加 --build 即复用已导入的镜像
docker compose up -d
```

镜像 tag 需与 `docker-compose.yml` 中的 `image` 一致，否则 compose 会当作缺失镜像去远程拉取。

## 三、验证清单

| 项 | 验证方式 |
|---|---|
| 双容器运行 | `docker compose ps` 均为 running/healthy |
| 首帧数据 | `/api/v1/ready` 返回 `ready:true`，`/api/v1/snapshot` 有 6 组点位 |
| 大屏渲染 | 打开域名，点位卡片显示静电压/告警级别/风机 SVG，底部双表有数据 |
| 风机动画 | 运行态：深色叶片旋转；待机：慢转/静止；故障：红环闪烁（内联 SVG，无图片资源依赖） |
| 实时推送 | 浏览器 Network 中 `/api/v1/stream` 保持连接，`http` 模式每轮询周期推一帧、`mqtt` 模式按采集节奏自适应（0.5~3s）收到 `snapshot` |
| 权限分级 | 匿名/普通用户只能看展示界面（无配置入口、卡片显示「只读」）；管理员登录后可见 3 个编辑入口 |
| 用户管理 | 「👥 用户管理」→ 新建 viewer / 改角色 / 启停 / 重置密码 / 删除；停用后该用户旧令牌立即失效 |
| 参数来源 | `/api/v1/params/state` 显示 `source=upstream`、版本号与 `writable`；接口异常时 `stale=true` |
| 风机控制 | 管理员登录 → 卡片「运行/停止」→ 二次确认 → 状态与风机动画立即切换（网关未实现写 DO 前，可用 `SHOW_FAN_CONTROL=false` 隐藏该控制条） |
| 配置弹窗 | 「⚙ 配置」→ 选择点位 → 修改开关/阈值/继电器设置 → 🔌 测试连接 → 保存 → 立即生效（切换前自动安全停机） |
| 链路配置弹窗 | 「🔗 链路配置」→ 编辑链路参数/从站通道/厂区 → 测试连接 → 保存设置（整份覆盖，**无「恢复上一版」**，回滚请走第三方自己的版本历史） |
| 诊断留痕 | 需要追溯第三方报文时，把 `MQTT_RAW_LOG` 改成 `on` 并 `docker compose restart backend`，然后 `curl -H "Authorization: Bearer <admin token>" "http://<域名>/api/v1/diagnostics/mqtt-raw?lines=200"`；文件在数据卷 `/app/data/mqtt-raw.log*` |
| 审计 | `/api/v1/fans/commands` 出现对应记录 |

## 四、运维命令

```bash
docker compose logs -f backend        # 结构化 JSON 日志，含 requestId
docker compose restart backend       # 配置变更或异常恢复
docker compose down                  # 下线（数据卷 esd-data 保留）
docker compose up -d --build         # 升级：重构建镜像，配置/审计/事件随数据库或数据卷保留
```

## 五、常见故障

| 现象 | 排查 |
|---|---|
| 启动即退出 | 查看 `docker compose logs backend`，多为 `.env` 缺项（env 校验快速失败） |
| `/ready` 返回 503 | 未拿到首帧快照：检查 `UPSTREAM_BASE_URL/TOKEN`、第三方接口连通与路径 |
| 大屏显示"离线" | Nginx SSE 缓冲配置、网络断开；`polls` 与 `lastError` 见 `/ready` |
| 控制提示"登录已过期" | access 15 分钟过期，前端自动用 httpOnly Cookie 刷新；仍失败请重新登录（被停用/改密也会立即 401） |
| 编辑提示 403 | 当前为 viewer 或匿名 → 需管理员登录；或 `UPSTREAM_PARAMS_WRITE=readonly`（第三方只读） |
| 编辑提示 502 | 第三方参数接口不可用；`stale=true` 时网关拒绝基于缓存的写入，避免覆盖第三方配置 |
| 控制 502 | 第三方控制接口不可达或拒绝，看后端日志 `upstream_command_*` |
| 配置/审计重启后丢失 | `DB_DRIVER=memory` 时数据落 `esd-data` 卷；生产应设 `DB_DRIVER=mysql` 并配 `DATABASE_URL`（PostgreSQL 驱动已移除） |
| 点位详情趋势为空 / 统计从 0 开始 | 趋势来自进程内缓存，服务重启后重新累计；等待若干轮轮询（`UPSTREAM_POLL_INTERVAL_MS`）即有曲线 |
| 历史回放提示 502 | 第三方历史接口不可达；核对 `UPSTREAM_HISTORY_PATH` 与 `pointId/from/to/limit` 契约，字段别名改 `normalizeHistory` |
| CORS 报错 | `CORS_ORIGIN` 必须与实际访问来源完全一致（含协议与端口） |

## 六、安全提示

- `.env` 已加入 `.gitignore`，不得提交；生产禁用通配符 CORS。
- HTTPS 由域名网关卸载时，在 `deploy/nginx.conf` 打开 HSTS 注释，并把 `NODE_ENV=production` 保持（Cookie `secure` 生效）。
- 控制命令在 Nginx 层单独限速（2r/s），后端还有全局限流、JWT 与 `requireRole('admin')` 双重鉴权。
- 首次登录后立即在「用户管理」中修改管理员口令，并按现场人员分配 `viewer`/`admin`；口令 scrypt 哈希存储，不返前端。
- 镜像内 Node 进程以非 root 用户运行；日志不记录口令与令牌。
