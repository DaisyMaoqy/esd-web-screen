@echo off
chcp 65001 >nul
setlocal EnableExtensions
title ESD Screen - Local dev launcher

rem =====================================================================
rem  ESD web screen - local dev one-click launcher (double-click me)
rem  Backend: mock data source + memory store, no real device touched.
rem  Frontend: Vite with hot reload. Open http://localhost:5173 after start.
rem  For production use Docker, see docs/DEPLOY.md.
rem  NOTE 1: flat goto structure on purpose, no multi-line () blocks.
rem  NOTE 2: keep this file pure ASCII and CRLF. UTF-8 / Chinese text in a
rem          .bat makes cmd mis-split lines and every line becomes
rem          "<something> is not recognized as an internal or external command".
rem =====================================================================

cd /d "%~dp0"
set "ROOT=%CD%"

echo.
echo [1/4] Check runtime
where node >nul 2>nul
if errorlevel 1 goto :no_node
echo     Node.js is ready
goto :node_ok

:no_node
echo     [ERROR] Node.js not found, install Node 22: https://nodejs.org/
echo     Or use Docker, see docs/DEV-LOCAL.md section 2
echo.
pause
exit /b 1

:node_ok
rem ---- local dev defaults: values already set in the system env are kept ----
if not defined ADMIN_USER          set "ADMIN_USER=admin"
if not defined ADMIN_PASSWORD      set "ADMIN_PASSWORD=Es@dmin2026"
if not defined VIEWER_USER         set "VIEWER_USER=viewer"
if not defined VIEWER_PASSWORD     set "VIEWER_PASSWORD=View@Screen2026"
if not defined JWT_ACCESS_SECRET   set "JWT_ACCESS_SECRET=dev_only_access_secret_change_me_32chars"
rem JWT_REFRESH_SECRET is optional now (unused by current code), not set here
set "NODE_ENV=development"
set "PORT=3000"
set "LOG_LEVEL=info"
if not defined DB_DRIVER     set "DB_DRIVER=memory"
if not defined UPSTREAM_MODE set "UPSTREAM_MODE=mock"
set "DATA_DIR=%ROOT%\backend\data"
set "CORS_ORIGIN=http://localhost:5173,http://localhost:8080"
echo     source %UPSTREAM_MODE% / store %DB_DRIVER% / admin %ADMIN_USER% / viewer %VIEWER_USER%

echo.
echo [2/4] Check dependencies
rem node_modules\package.json does not exist on a normal npm install, so check
rem the lock file npm writes there instead (otherwise we re-install every run).
if exist "%ROOT%\backend\node_modules\.package-lock.json" goto :be_ready
if exist "%ROOT%\backend\node_modules\tsx\package.json" goto :be_ready
echo     First run, installing backend deps...
cd /d "%ROOT%\backend"
call npm.cmd install
if errorlevel 1 goto :npm_fail
:be_ready
echo     Backend deps ready
if exist "%ROOT%\frontend\node_modules\.package-lock.json" goto :fe_ready
if exist "%ROOT%\frontend\node_modules\vite\package.json" goto :fe_ready
echo     First run, installing frontend deps...
cd /d "%ROOT%\frontend"
call npm.cmd install
if errorlevel 1 goto :npm_fail
:fe_ready
echo     Frontend deps ready

echo.
echo [3/4] Kill leftover processes of this repo, then start backend (window ESD-Backend-3000)
if "%REUSE_BE%"=="1" goto :be_skip_clean
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\kill-dev-ports.ps1" -Root "%ROOT%"
:be_skip_clean
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul
if errorlevel 1 goto :be_start
echo     Port 3000 is taken, reusing the running backend (no second instance)
curl.exe -s -m 3 http://127.0.0.1:3000/api/v1/health >nul 2>nul
if errorlevel 1 echo     [WARN] Owner does not answer /api/v1/health, may not be our backend
goto :be_done

:be_start
cd /d "%ROOT%\backend"
start "ESD-Backend-3000" cmd /k "call npm.cmd run dev"

:be_done
echo [4/4] Start frontend (window ESD-Frontend-5173)
netstat -ano | findstr /R /C:":5173 .*LISTENING" >nul
if errorlevel 1 goto :fe_start
echo     Port 5173 is taken, reusing the running frontend
goto :fe_done

:fe_start
cd /d "%ROOT%\frontend"
start "ESD-Frontend-5173" cmd /k "call npm.cmd run dev"

:fe_done

echo     Waiting for the frontend to compile...
rem ping instead of timeout: timeout dies with "Input redirection is not supported"
rem whenever the script is run with stdin redirected (CI, piping, < nul).
ping -n 7 127.0.0.1 >nul
start "" http://localhost:5173

echo.
echo =====================================================================
echo  Both services run in their own windows, close a window to stop it.
echo    Backend API  http://localhost:3000
echo    Screen page  http://localhost:5173
echo  Login: admin %ADMIN_USER% / viewer %VIEWER_USER%
echo  Those are local dev defaults only, code changes hot-reload.
echo =====================================================================
echo.
pause
exit /b 0

:npm_fail
echo     [ERROR] Dependency install failed, check the network and run this file again
echo.
pause
exit /b 1
