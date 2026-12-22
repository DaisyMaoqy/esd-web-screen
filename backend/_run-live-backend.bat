@echo off
chcp 65001 >nul
setlocal EnableExtensions
title ESD-Backend-3000-MQTT
cd /d "%~dp0"

rem Backend-only launcher (restart backend without restarting Vite).
rem Daily use: double-click dev-start-mqtt.bat at repo root (starts both).
rem Keep every comment ASCII: cmd mis-parses Chinese text in .bat under some codepages.
set "ROOT=%~dp0.."
for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%~dp0.env.live") do set "%%A=%%B"
if not defined UPSTREAM_MODE      set "UPSTREAM_MODE=mqtt"
if not defined MQTT_MACHINE_ID    set "MQTT_MACHINE_ID=machine-001"
if not defined MQTT_QOS           set "MQTT_QOS=1"
if not defined ADMIN_USER         set "ADMIN_USER=admin"
if not defined ADMIN_PASSWORD     set "ADMIN_PASSWORD=Es@dmin2026"
if not defined VIEWER_USER        set "VIEWER_USER=viewer"
if not defined VIEWER_PASSWORD    set "VIEWER_PASSWORD=View@Screen2026"
if not defined JWT_ACCESS_SECRET  set "JWT_ACCESS_SECRET=dev_only_access_secret_change_me_32chars"
set "NODE_ENV=development"
set "PORT=3000"
set "LOG_LEVEL=info"
if not defined DB_DRIVER     set "DB_DRIVER=memory"
set "DATA_DIR=%ROOT%\backend\data"
set "CORS_ORIGIN=http://localhost:5173,http://localhost:8080"

echo [ESD] upstream=%UPSTREAM_MODE% broker=%MQTT_URL% machine=%MQTT_MACHINE_ID%
call npm.cmd run dev
