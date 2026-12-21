@echo off
cd /d "%~dp0"
if not exist "web\dist\index.html" (
  echo [QuotaPulse] Building project...
  call npm run build
)
start "" /b npm --workspace=desktop run start
