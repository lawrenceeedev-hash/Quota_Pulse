@echo off
cd /d "%~dp0"
set "EXE=desktop-native\bin\Release\net11.0-windows\QuotaPulse.exe"
if not exist "web\dist\index.html" (
  echo [QuotaPulse 2.0] Building frontend and backend...
  call npm run build:shared && call npm run build:server && call npm run build:web
)
if not exist "%EXE%" (
  echo [QuotaPulse 2.0] Building native WebView2 desktop host...
  call npm run build:desktop
)
start "" "%EXE%"
