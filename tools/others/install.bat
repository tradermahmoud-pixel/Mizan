@echo off
title Auto-update setup
cd /d "%~dp0"
if not exist "%~dp0install.js" goto nozip
if not exist "%~dp0known.json" goto nozip
net session >nul 2>&1
if not errorlevel 1 goto admin
if "%~1"=="elevated" goto admin
echo.
echo   Asking Windows for administrator permission - please choose YES.
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList 'elevated' -Verb RunAs" 2>nul
if not errorlevel 1 exit /b
echo   Permission was not given - continuing without it.

:admin
set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE for /f "delims=" %%i in ('powershell -NoProfile -Command "(Get-Process node | Select-Object -First 1).Path" 2^>nul') do set "NODE=%%i"
if not defined NODE goto nonode
"%NODE%" "%~dp0install.js"
echo.
pause
exit /b

:nozip
echo.
echo   Please EXTRACT the zip first:
echo   right-click the zip file, choose "Extract All", then run install.bat from the new folder.
echo.
pause
exit /b 1

:nonode
echo.
echo   Node.js was not found. Make sure this is the M1 server, start the programs, then run install.bat again.
echo.
pause
exit /b 1
