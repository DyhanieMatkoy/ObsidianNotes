@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-exe.ps1" -OutputName dist_windows_release
set "BUILD_EXIT=%ERRORLEVEL%"
if not "%BUILD_EXIT%"=="0" echo Build failed with exit code %BUILD_EXIT%.
exit /b %BUILD_EXIT%
