@echo off
setlocal
cd /d "%~dp0"
title Middara AI Simulator
echo ==============================================
echo   Middara AI Simulator - starting local server
echo ==============================================
echo.

where py >nul 2>&1
if %errorlevel%==0 (
  py -3 -c "import sys" >nul 2>&1
  if not errorlevel 1 (
    py -3 serve.py
    goto :done
  )
)
where python >nul 2>&1
if %errorlevel%==0 (
  python -c "import sys" >nul 2>&1
  if not errorlevel 1 (
    python serve.py
    goto :done
  )
)

echo Python was not found - using the built-in Windows PowerShell server instead.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1"

:done
echo.
pause
