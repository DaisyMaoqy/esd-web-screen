@echo off
chcp 65001 >nul
setlocal EnableExtensions
title ESD 大屏 - 本地开发启动器

rem =====================================================================
rem  静电监控网页大屏 · 本地开发一键启动（双击本文件即可）
rem  后端 mock 数据源 + 内存库，不触碰任何真实设备；前端 Vite 热更新
rem  启动后访问  http://localhost:5173
rem  生产部署请用 Docker，见 docs/DEPLOY.md；本脚本仅供本机开发调试
rem  注：本文件刻意用 goto 扁平结构，不用跨行括号块，兼容 LF 行尾
rem =====================================================================

cd /d "%~dp0"
set "ROOT=%CD%"

echo.
echo [1/4] 检查运行环境
where node >nul 2>nul
if errorlevel 1 goto :no_node
echo     Node.js 已就绪
goto :node_ok

:no_node
echo     [错误] 未检测到 Node.js，请先安装 Node 22：https://nodejs.org/
echo     或改用 Docker 方式启动，见 docs/DEV-LOCAL.md 第二节
echo.
pause
exit /b 1

:node_ok
rem ---- 本地开发默认配置：系统环境里已设过的变量不会被覆盖 ----
if not defined ADMIN_USER          set "ADMIN_USER=admin"
if not defined ADMIN_PASSWORD      set "ADMIN_PASSWORD=Es@dmin2026"
if not defined VIEWER_USER         set "VIEWER_USER=viewer"
if not defined VIEWER_PASSWORD     set "VIEWER_PASSWORD=View@Screen2026"
if not defined JWT_ACCESS_SECRET   set "JWT_ACCESS_SECRET=dev_only_access_secret_change_me_32chars"
if not defined JWT_REFRESH_SECRET  set "JWT_REFRESH_SECRET=dev_only_refresh_secret_change_me_32chars"
set "NODE_ENV=development"
set "PORT=3000"
set "LOG_LEVEL=info"
set "DB_DRIVER=memory"
set "UPSTREAM_MODE=mock"
set "DATA_DIR=%ROOT%\backend\data"
set "CORS_ORIGIN=http://localhost:5173,http://localhost:8080"
echo     数据源 mock / 存储 memory / 管理员 %ADMIN_USER% / 只读 %VIEWER_USER%

echo.
echo [2/4] 检查依赖
if exist "%ROOT%\backend\node_modules\package.json" goto :be_ready
echo     首次运行，正在安装后端依赖...
cd /d "%ROOT%\backend"
call npm.cmd install
if errorlevel 1 goto :npm_fail
:be_ready
echo     后端依赖已就绪
if exist "%ROOT%\frontend\node_modules\package.json" goto :fe_ready
echo     首次运行，正在安装前端依赖...
cd /d "%ROOT%\frontend"
call npm.cmd install
if errorlevel 1 goto :npm_fail
:fe_ready
echo     前端依赖已就绪

echo.
echo [3/4] 启动后端（窗口名 ESD-Backend-3000）
cd /d "%ROOT%\backend"
start "ESD-Backend-3000" cmd /k "call npm.cmd run dev"

echo [4/4] 启动前端（窗口名 ESD-Frontend-5173）
cd /d "%ROOT%\frontend"
start "ESD-Frontend-5173" cmd /k "call npm.cmd run dev"

echo     等待前端编译就绪...
timeout /t 6 /nobreak >nul
start "" http://localhost:5173

echo.
echo =====================================================================
echo  两个服务已各自在独立窗口启动，关闭对应窗口即停止该服务
echo    后端 API   http://localhost:3000
echo    大屏页面   http://localhost:5173
echo  登录口令     管理员 %ADMIN_USER% / 只读 %VIEWER_USER%
echo  上述口令仅为本机开发默认值；改代码会自动热更新
echo =====================================================================
echo.
pause
exit /b 0

:npm_fail
echo     [错误] 依赖安装失败，请检查网络后重新双击本脚本
echo.
pause
exit /b 1
