@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 需要 Node.js 18 或更高版本：https://nodejs.org/
  echo 需要 Java 25 或更高版本（26.4.x 服务端）：https://www.java.com/
  pause
  exit /b 1
)
node bin\voxel-server.js start %*
echo.
pause
