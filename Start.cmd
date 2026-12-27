@echo off
setlocal
where.exe pwsh.exe >nul 2>nul || (echo PowerShell 7 not found. & pause & exit /b 1)
where.exe node.exe >nul 2>nul || (echo Node.js not found. & pause & exit /b 1)
if not exist "%~dp0panel.cjs" (echo Missing panel.cjs. & pause & exit /b 1)
node.exe "%~dp0panel.cjs" --open
if errorlevel 1 pause
