@echo off
title VELOX Dashboard - ATLAS 1.4.3 (Team Turquoise)
cd /d "%~dp0"
echo ============================================================
echo   VELOX DASHBOARD - ATLAS Rev 1.4.3 Super App
echo   USBasp EEPROM / Telemetri / Fizik Simulatoru / Pist Studyo
echo ============================================================
echo.
if not exist "node_modules" (
  echo [1/2] Bagimliliklar kuruluyor...
  call npm install
)
if not exist "dist\index.html" (
  echo [2/2] Arayuz derleniyor...
  call npm run build
)
echo Sunucu baslatiliyor: http://127.0.0.1:4321
start "" "http://127.0.0.1:4321"
call npm run start
pause
