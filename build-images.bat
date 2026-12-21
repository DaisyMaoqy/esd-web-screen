@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul

REM 构建并导出 ESD 大屏离线镜像包
REM 文件名带时间戳，每次生成新包，不覆盖历史包
REM 用法：双击运行，或在项目根目录执行 build-images.bat

cd /d "%~dp0"

echo ============================================
echo   ESD 大屏 - 构建并导出离线镜像包
echo ============================================
echo.

REM 1. 用当前时间生成时间戳 YYYYMMDDHHMMSS（用 PowerShell，避免 wmic 被安全软件拦截）
for /f %%I in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMddHHmmss"') do set "TS=%%I"
if not defined TS (
  echo [错误] 无法获取系统时间，请检查 PowerShell 是否可用。
  exit /b 1
)

set "OUT=dist-docker\esd-web-screen-images-%TS%.tar"

echo [1/3] 构建前后端镜像...
docker compose build
if errorlevel 1 (
  echo [错误] 镜像构建失败，已中止导出。
  exit /b 1
)

echo.
echo [2/3] 导出离线镜像包...
echo   输出: %OUT%
if not exist dist-docker mkdir dist-docker
docker save -o "%OUT%" esd-web-screen-frontend:1.0.0 esd-web-screen-backend:1.0.0
if errorlevel 1 (
  echo [错误] 镜像导出失败。
  exit /b 1
)

echo.
echo [3/3] 完成，当前 dist-docker 目录下的镜像包:
dir /b dist-docker\esd-web-screen-images-*.tar

echo.
echo 提示: 历史包保留不删。交付第三方时只拷贝最新时间戳的那个 tar，
echo       并将 dist-docker 下的 docker-compose.yml / .env.demo / .env.example / README.md 一并拷出。
echo.
pause
