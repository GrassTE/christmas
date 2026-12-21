@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0local-start.ps1"
exit /b %ERRORLEVEL%
