@echo off
rem Starts Nightshift and opens it in your browser. The first time, it sets itself up.
rem This window closes by itself. To stop Nightshift, use its icon next to the clock.
rem   nightshift.cmd --background   starts without opening the browser
rem   nightshift.cmd --console      runs in this window, to see what it's doing
rem   nightshift.cmd --quit         stops it
setlocal
title Nightshift
cd /d "%~dp0"
if not exist "%~dp0src\launch.ts" (
  echo The rest of Nightshift isn't here. If you opened this inside a zip file, unzip the whole thing first.
  pause
  exit /b 1
)
set "NIGHTSHIFT_TRIED="
set "NIGHTSHIFT_FLAGS=--disable-warning=ExperimentalWarning"
rem A proxy must not get what stays on this PC.
if defined NO_PROXY set "NO_PROXY=%NO_PROXY%,"
set "NO_PROXY=%NO_PROXY%localhost,127.0.0.1"
rem The Node installed on this PC comes first if it can run Nightshift.
for %%N in (node.exe) do set "NIGHTSHIFT_NODE=%%~$PATH:N"
if defined NIGHTSHIFT_NODE "%NIGHTSHIFT_NODE%" %NIGHTSHIFT_FLAGS% -e "process.exit(process.features.typescript&&require('node:sqlite')?0:1)" >nul 2>nul && goto start
set "NIGHTSHIFT_NODE=%~dp0runtime\node\node.exe"
:start
if not exist "%NIGHTSHIFT_NODE%" goto setup
"%NIGHTSHIFT_NODE%" %NIGHTSHIFT_FLAGS% src\launch.ts %*
set "NIGHTSHIFT_CODE=%errorlevel%"
if "%NIGHTSHIFT_CODE%"=="3" goto setup
if not "%NIGHTSHIFT_CODE%"=="0" pause
exit /b %NIGHTSHIFT_CODE%

:setup
if defined NIGHTSHIFT_TRIED (
  echo Setting up didn't work. The lines above say why.
  pause
  exit /b 1
)
set "NIGHTSHIFT_TRIED=1"
echo Nightshift is getting ready. This takes a minute or two and only happens once per version.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1" -Node "%NIGHTSHIFT_NODE%"
if errorlevel 1 (
  echo.
  echo Setting up didn't work. The lines above say why.
  pause
  exit /b 1
)
goto start
