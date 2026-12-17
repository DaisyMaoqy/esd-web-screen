# JWT 密钥生成与配置（简版）

密钥不由代码生成，部署前在部署机用随机源生成，写入 `.env`；后端启动时读取并校验（各 ≥32 位），缺失即拒绝启动。

## 一、三步完成

### 1. 生成

在 PowerShell（或 Git Bash）里执行一次，输出两串随机字符：

```powershell
node -e "const c=require('crypto');console.log(c.randomBytes(48).toString('hex'));console.log(c.randomBytes(48).toString('hex'))"
```

### 2. 填入

把 `.env.example` 复制为 `.env`，将两串分别粘贴到对应行：

```powershell
Copy-Item .env.example .env
```

```dotenv
JWT_ACCESS_SECRET=第一行
JWT_REFRESH_SECRET=第二行
```

### 3. 重启并验证

```bash
docker compose up -d --build
```

打开大屏能正常登录即成功；本地直跑 `node dist/index.js` 时，把两串作为启动命令的环境变量传入后重启。

## 二、四个注意点

1. 每串**至少 32 位**，且两串**不能相同**（上面命令给出的是 96 位十六进制）。
2. `.env` 已被 `.gitignore` 忽略，不提交、不打进镜像；`CHANGE_ME_*` 占位符和本地开发密钥不得带到生产。
3. 更换 `JWT_ACCESS_SECRET` 会让已签发的 15 分钟 access token 立即失效，前端会自动用 refresh 换新令牌；refresh 会话不受影响。
4. 当前本地开发实例已有可用密钥，不更换也能正常运行；密钥与管理员口令是两件事（口令在「👥 用户管理」中修改）。

> 相关位置：`.env.example:13-14`（模板）、`backend/src/config/env.ts:12-13`（启动校验）、`backend/src/middleware/auth.ts:22-27`（签发/校验）、`docker-compose.yml` 的 `backend.env_file`（注入）、`docs/DEPLOY.md` 第二节（部署全步骤）。
