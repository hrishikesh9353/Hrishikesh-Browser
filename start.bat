@echo off
setlocal
cd /d "%~dp0"

if not exist package.json (
  echo package.json nahi mila. start.bat ko D:\Hrishikesh-browser project folder mein rakho.
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js install nahi hai. Node.js 22 ya newer install karke dobara try karo.
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo npm nahi mila. Node.js ko reinstall karke terminal restart karo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Packages install ho rahe hain...
  call npm install
  if errorlevel 1 (
    echo npm install fail hua. Upar wala error dekho.
    pause
    exit /b 1
  )
)

echo Hrishikesh app aur local API start ho rahe hain...
call npm run dev
set "APP_EXIT=%ERRORLEVEL%"
if not "%APP_EXIT%"=="0" echo App band hua. Upar terminal mein error check karo.
pause
exit /b %APP_EXIT%
