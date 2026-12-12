@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo npm install failed!
    pause
    exit /b 1
  )
)
echo Starting Gun Duel Chess...
call npm run dev -- --open
