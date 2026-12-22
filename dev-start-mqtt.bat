@echo off
chcp 65001 >nul
setlocal EnableExtensions
title ESD 大屏 - 实机 MQTT 模式启动器

rem =====================================================================
rem  静电监控网页大屏 · 实机模式一键启动（双击本文件即可）
rem  读取 backend\.env.live 里的 MQTT 参数，以 mqtt 数据源拉起前后端
rem  与 dev-start.bat 的区别：dev-start.bat 固定 mock 假数据，本文件连真实 Broker
rem  前置：先关掉正在跑的 ESD-Backend-3000（mock 版）窗口，否则 3000 端口冲突
rem =====================================================================

cd /d "%~dp0"
set "ROOT=%CD%"
set "ENVFILE=%ROOT%\backend\.env.live"

echo.
echo [1/4] 读取实机配置
if exist "%ENVFILE%" goto :env_ok
echo     [错误] 缺少 %ENVFILE%
echo     请把 backend\mqtt-live.env.example 复制成 backend\.env.live，并填入 Broker 地址 / 账号 / 口令
echo.
pause
exit /b 1

:env_ok
for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%ENVFILE%") do set "%%A=%%B"
if not defined UPSTREAM_MODE set "UPSTREAM_MODE=mqtt"
if not defined MQTT_MACHINE_ID set "MQTT_MACHINE_ID=machine-001"
if not defined MQTT_QOS set "MQTT_QOS=1"
echo     数据源 %UPSTREAM_MODE% / Broker %MQTT_URL% / 机器 %MQTT_MACHINE_ID% / QoS %MQTT_QOS%

echo.
echo [2/4] 检查 3000 端口
set "REUSE_BE=0"
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul
if errorlevel 1 goto :port_ok
set "REUSE_BE=1"
set "BUSY_PID="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":3000 .*LISTENING"') do set "BUSY_PID=%%P"
echo     3000 已被占用（PID %BUSY_PID%），先看是不是本项目后端
curl.exe -s -m 3 http://127.0.0.1:3000/api/v1/health >nul 2>nul
if errorlevel 1 goto :port_conflict
echo     健康检查通过：复用已在运行的后端，只启动前端并打开页面
goto :check_done

:port_conflict
echo     [冲突] 该端口没有应答 /api/v1/health，说明不是本项目后端
echo     结束占用进程后重新双击本文件，或换端口：set PORT=3001
echo        taskkill /PID %BUSY_PID% /F
echo.
pause
exit /b 1

:port_ok
echo     3000 端口空闲

:check_done

echo.
echo [3/4] 以实机 MQTT 模式启动前后端（窗口名同上）
call "%ROOT%\dev-start.bat"
exit /b 0
