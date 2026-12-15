@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 2
node scripts\windows\start.mjs 13 %*
set "result=%errorlevel%"
if /i not "%~1"=="--check" pause
exit /b %result%
