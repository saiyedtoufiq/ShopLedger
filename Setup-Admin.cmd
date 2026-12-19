@echo off
setlocal
cd /d "%~dp0"
if exist "data\staff.json" (
  echo Staff accounts already exist. This setup will not change passwords.
  pause
  exit /b 1
)
set "runtime=node"
if exist "%APPDATA%\nvm\v22.23.0\node.exe" set "runtime=%APPDATA%\nvm\v22.23.0\node.exe"
echo ShopLedger first-time setup for username admin
echo Enter the same password twice, using 8 to 12 characters.
echo The password will stay invisible while you type.
"%runtime%" lib\staff.js admin admin
if not exist "data\staff.json" (
  echo Setup failed. Read the message above and run setup again.
) else (
  echo Sign in as admin at http://localhost:3000
)
pause
