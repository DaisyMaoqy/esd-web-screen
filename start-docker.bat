@echo off
chcp 65001 >nul
setlocal

REM ============================================================
REM ESD 网页大屏 —— Docker 一键启动脚本
REM
REM 背景：本机火绒安全软件会拦截对
REM   C:\Users\Win10\.docker\daemon.json 的写入（rename 时 Access is denied），
REM   导致 Docker Desktop 默认方式启动必定崩溃。
REM 解决：把 Docker 的用户目录重定向到 C:\DockerHome（不在火绒保护范围），
REM   用 USERPROFILE/HOME 环境变量启动 Docker Desktop。
REM
REM 用法：重启电脑后、或 Docker 未运行时，双击本脚本即可。
REM   脚本会：启动 Docker Desktop -> 等待 daemon 就绪 -> 启动本项目容器。
REM   如果镜像已有（首次已构建），不会重新构建。
REM ============================================================

set "DOCKER_HOME=C:\DockerHome"
set "DOCKER_EXE=C:\Program Files\Docker\Docker\resources\bin\docker.exe"
set "DESKTOP_EXE=C:\Program Files\Docker\Docker\Docker Desktop.exe"
set "PROJ_DIR=E:\mqy\git\esd-web-screen"

echo [1/3] 检查 Docker Desktop 是否运行...
tasklist /FI "IMAGENAME eq Docker Desktop.exe" 2>NUL | find /I "Docker Desktop.exe" >NUL
if %ERRORLEVEL% EQU 0 (
    echo       Docker Desktop 已在运行，跳过启动。
) else (
    echo       以重定向用户目录方式启动 Docker Desktop...
    set "USERPROFILE=%DOCKER_HOME%"
    set "HOME=%DOCKER_HOME%"
    start "" "%DESKTOP_EXE%"
    echo       等待 daemon 就绪（最多 90 秒）...
    set /a WAIT=0
    :waitloop
    "%DOCKER_EXE%" info --format "{{.ServerVersion}}" >NUL 2>&1
    if %ERRORLEVEL% EQU 0 goto ready
    set /a WAIT+=3
    if %WAIT% GEQ 90 (
        echo       [错误] daemon 90 秒内未就绪，请检查 Docker Desktop 是否弹出错误窗口。
        pause
        exit /b 1
    )
    timeout /t 3 /nobreak >NUL
    goto waitloop
)
:ready
echo       daemon 已就绪。

echo [2/3] 启动项目容器...
cd /d "%PROJ_DIR%"
"%DOCKER_EXE%" compose up -d
if %ERRORLEVEL% NEQ 0 (
    echo       [提示] 若容器不存在，将自动构建...
    "%DOCKER_EXE%" compose up -d --build
)

echo [3/3] 验证服务...
timeout /t 5 /nobreak >NUL
"%DOCKER_EXE%" compose ps
echo.
echo       前端页面：http://localhost:8080/
echo       后端健康：http://localhost:8080/api/v1/health
echo.
echo 完成。按任意键关闭窗口（容器在后台继续运行）。
pause >nul
