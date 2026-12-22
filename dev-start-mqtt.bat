@echo off
chcp 65001 >nul
setlocal EnableExtensions
title ESD Screen - Live MQTT launcher

rem =====================================================================
rem  ESD web screen - one-click launcher in LIVE mode (double-click me)
rem  Reads MQTT settings from backend\.env.live and starts back+front end
rem  Difference vs dev-start.bat: dev-start.bat uses mock data, this one
rem  connects to the real third-party Broker.
rem  NOTE: keep this file pure ASCII and CRLF. UTF-8/Chinese text inside a
rem  .bat makes cmd mis-split lines and every line becomes
rem  "<something> is not recognized as an internal or external command".
rem =====================================================================

cd /d "%~dp0"
set "ROOT=%CD%"
set "ENVFILE=%ROOT%\backend\.env.live"

echo.
echo [1/4] Load live MQTT config
if exist "%ENVFILE%" goto :env_ok
echo     [ERROR] Missing %ENVFILE%
echo     Copy backend\mqtt-live.env.example to backend\.env.live and fill in broker / user / password
echo.
pause
exit /b 1

:env_ok
for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%ENVFILE%") do set "%%A=%%B"
if not defined UPSTREAM_MODE set "UPSTREAM_MODE=mqtt"
if not defined MQTT_MACHINE_ID set "MQTT_MACHINE_ID=machine-001"
if not defined MQTT_QOS set "MQTT_QOS=1"
echo     source %UPSTREAM_MODE% / broker %MQTT_URL% / machine %MQTT_MACHINE_ID% / QoS %MQTT_QOS%

echo.
echo [2/4] Kill leftover processes of this repo, then check port 3000
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\kill-dev-ports.ps1" -Root "%ROOT%"
set "REUSE_BE=0"
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul
if errorlevel 1 goto :port_ok
set "REUSE_BE=1"
set "BUSY_PID="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":3000 .*LISTENING"') do set "BUSY_PID=%%P"
echo     Port 3000 is taken (PID %BUSY_PID%), checking whether it is our backend
curl.exe -s -m 3 http://127.0.0.1:3000/api/v1/health >nul 2>nul
if errorlevel 1 goto :port_conflict
echo     Health check OK: reuse the running backend, only start the front end
goto :check_done

:port_conflict
echo     [CONFLICT] Port 3000 does not answer /api/v1/health, so it is NOT our backend
echo     Kill the owner and double-click again, or use another port: set PORT=3001
echo        taskkill /PID %BUSY_PID% /F
echo.
pause
exit /b 1

:port_ok
echo     Port 3000 is free

:check_done

echo.
echo [3/4] Start back end and front end in LIVE MQTT mode
call "%ROOT%\dev-start.bat"
exit /b 0
