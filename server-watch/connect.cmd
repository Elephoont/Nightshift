@echo off
rem Connects this PC to Nightshift on another one, so it can tell you when a program here stops working.
setlocal
title Nightshift server watch
echo In Nightshift on your other PC, open Settings, Other devices, and copy the connection code.
echo.
set /p "CODE=Paste it here: "
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server-watch.ps1" -Connect "%CODE%"
echo.
pause
