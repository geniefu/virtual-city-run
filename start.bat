@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==================================================
echo   Virtual City Run - 居家虛擬城市跑步系統
echo ==================================================
echo.

if not exist "node_modules" (
  echo [1/2] 首次啟動，正在安裝相依套件...
  set NODE_OPTIONS=--use-system-ca
  call npm install
  if errorlevel 1 (
    echo 套件安裝失敗，請確認已安裝 Node.js 並檢查網路連線。
    pause
    exit /b 1
  )
)

echo [2/2] 正在啟動本機 HTTPS 伺服器...
echo 啟動後會自動開啟電視端畫面 (https://localhost:3443/)
echo 按 Ctrl+C 可停止伺服器。
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && start https://localhost:3443/"
node --use-system-ca server.js
pause
