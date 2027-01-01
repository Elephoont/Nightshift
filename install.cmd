@echo off
rem Installs Nightshift for your Windows account, or updates it. Needs no admin rights. Safe to run again.
setlocal
title Install Nightshift
if not exist "%~dp0scripts\install.ps1" (
  echo The rest of Nightshift isn't here. If you opened this inside a zip file, unzip the whole thing first.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1" %*
set "NIGHTSHIFT_CODE=%errorlevel%"
echo.
pause
exit /b %NIGHTSHIFT_CODE%
