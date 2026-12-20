@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 需要 Node.js 18 或更高版本：https://nodejs.org/
  echo VoxelMC 自研核心不需要 Java，也不需要 server.jar。
  pause
  exit /b 1
)
node bin\voxel-server.js start %*
echo.
pause
