@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul

REM Build and export the ESD offline image package.
REM Output is a ZIP that contains the docker-save TAR (delivery always ships zip).
REM File name carries a timestamp; historical packages are kept, never overwritten.
REM Usage: double-click, or run build-images.bat in the project root.

cd /d "%~dp0"

echo ============================================
echo   ESD screen - build and export offline images
echo ============================================
echo.

REM 1. Timestamp YYYYMMDDHHMMSS (via PowerShell, wmic is often blocked by AV)
for /f %%I in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMddHHmmss"') do set "TS=%%I"
if not defined TS (
  echo [ERROR] Cannot read system time. Check that PowerShell is available.
  exit /b 1
)

set "TAR=dist-docker\esd-web-screen-images-%TS%.tar"
set "ZIP=dist-docker\esd-web-screen-images-%TS%.zip"

echo [1/4] Building frontend and backend images...
docker compose build
if errorlevel 1 (
  echo [ERROR] Image build failed. Export aborted.
  exit /b 1
)

echo.
echo [2/4] Exporting images with docker save...
echo   temp: %TAR%
if not exist dist-docker mkdir dist-docker
docker save -o "%TAR%" esd-web-screen-frontend:1.0.0 esd-web-screen-backend:1.0.0
if errorlevel 1 (
  echo [ERROR] docker save failed.
  exit /b 1
)

echo.
echo [3/4] Repacking the tar content files into a zip...
echo   output: %ZIP%
REM The zip is built from the tar's CONTENT files (index.json / manifest.json /
REM blobs/...), not by putting the tar inside a zip. The tar itself is untouched.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\tar-to-zip.ps1" -Tar "%TAR%" -Zip "%ZIP%"
if errorlevel 1 (
  echo [ERROR] tar-to-zip failed. The tar is intact: %TAR%
  exit /b 1
)
if not exist "%ZIP%" (
  echo [ERROR] zip not created. The tar is intact: %TAR%
  exit /b 1
)

echo.
echo [4/4] Done. Both files are kept in dist-docker:
dir /b dist-docker\esd-web-screen-images-*.tar
dir /b dist-docker\esd-web-screen-images-*.zip

echo.
echo Note: the .tar is the docker save source and stays; the .zip holds the same
echo       content files (index.json / manifest.json / blobs/...).
echo       Hand over either one; the receiver can load the tar directly, or from
echo       the zip: unzip, then  tar -cf x.tar -C ^<unzip-dir^> .  and
echo         docker load -i x.tar
echo       Historical packages are kept, never overwritten.
echo       Also copy docker-compose.yml / .env.demo / .env.example / README.md from dist-docker.
echo.
pause