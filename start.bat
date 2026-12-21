@echo off
REM Klik dua kali file ini untuk menjalankan Stage Timer di Windows.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js belum terpasang. Unduh versi LTS di https://nodejs.org lalu jalankan lagi.
  echo.
  pause
  exit /b 1
)
start "" http://localhost:3000/controller
node server.js
pause
