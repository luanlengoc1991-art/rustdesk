@echo off
chcp 65001 >nul
echo ================================================================
echo   RUSTDESK 1 CHAM + MCP SERVER (iPhone -^> May Tinh 24/7)
echo ================================================================
where node >nul 2>nul
if %ERRORLEVEL% EQU 0 (
  node "%~dp0register-mcp.cjs"
)
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0setup-unattended.ps1" -AutoPassword
