@echo off
REM ============================================================
REM  build-all.bat - Build both Obsidian Notes app versions
REM
REM  Runs the APK build first (which produces web/dist), then
REM  the Windows EXE build reusing that bundle (-SkipWebBuild)
REM  so the Vue bundle is only compiled once.
REM
REM  Usage:
REM    build-all.bat            - clean build of both apps
REM    build-all.bat -skipweb   - reuse existing web\dist
REM    build-all.bat -release   - sign the APK with release key
REM
REM  Outputs:
REM    obsidian-notes.apk           (Android)
REM    dist_windows\Obsidian Notes.exe  +  ObsidianNotes-Windows.zip
REM ============================================================

setlocal enabledelayedexpansion

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

REM --- arg parsing ---
set "SKIPWEB="
set "RELEASE="
:parse
if "%~1"=="" goto parsed
if /i "%~1"=="-skipweb"  ( set "SKIPWEB=1"  & shift & goto parse )
if /i "%~1"=="-release"  ( set "RELEASE=1"  & shift & goto parse )
if /i "%~1"=="--help"    ( goto usage )
if /i "%~1"=="-h"        ( goto usage )
echo Unknown argument: %~1
goto usage
:parsed

echo ============================================================
echo  Obsidian Notes - building both app versions
echo  Root: %ROOT%
echo ============================================================

REM --- Step 1: APK build (builds web\dist unless -skipweb) ---
echo.
echo ^>^>^> [1/2] Building Android APK
set "APK_ARGS="
if defined SKIPWEB set "APK_ARGS=-SkipWebBuild"
if defined RELEASE set "APK_ARGS=%APK_ARGS% -Release"

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\build-apk.ps1" %APK_ARGS%
set "APK_EXIT=%ERRORLEVEL%"

if not "%APK_EXIT%"=="0" (
    echo.
    echo [1/2] APK build FAILED ^(exit %APK_EXIT%^)
) else (
    echo.
    echo [1/2] APK build OK
)

REM --- Step 2: EXE build (reuse web\dist from APK step) ---
echo.
echo ^>^>^> [2/2] Building Windows EXE
REM Always pass -SkipWebBuild: the APK step already produced web\dist,
REM so rebuilding would just waste time. If -skipweb was requested
REM by the user, web\dist still exists from a prior build.
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\build-exe.ps1" -SkipWebBuild
set "EXE_EXIT=%ERRORLEVEL%"

if not "%EXE_EXIT%"=="0" (
    echo.
    echo [2/2] EXE build FAILED ^(exit %EXE_EXIT%^)
) else (
    echo.
    echo [2/2] EXE build OK
)

REM --- Summary ---
echo.
echo ============================================================
echo  BUILD SUMMARY
echo ============================================================
if "%APK_EXIT%"=="0" (
    echo   APK : OK  -^> %ROOT%\obsidian-notes.apk
) else (
    echo   APK : FAILED ^(exit %APK_EXIT%^)
)
if "%EXE_EXIT%"=="0" (
    echo   EXE : OK  -^> %ROOT%\dist_windows\Obsidian Notes.exe
    echo   ZIP : OK  -^> %ROOT%\ObsidianNotes-Windows.zip
) else (
    echo   EXE : FAILED ^(exit %EXE_EXIT%^)
)
echo ============================================================

set /a "FINAL=APK_EXIT + EXE_EXIT"
if "%FINAL%"=="0" (
    echo  All builds succeeded.
) else (
    echo  One or more builds failed - see output above.
)

endlocal & exit /b %FINAL%

:usage
echo.
echo Usage: build-all.bat [-skipweb] [-release]
echo   -skipweb   Reuse existing web\dist instead of rebuilding the Vue bundle
echo   -release   Sign the APK with the release keystore (prompts for password)
echo.
echo Without args, builds both APK and Windows EXE from a fresh web bundle.
endlocal & exit /b 1
