@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === CEO Asistan Kurulumu Baslatiliyor ===
python scripts\install_host.py
echo.
echo Yukarida "sonuc": "TAMAM" goruyorsaniz tarayicinizda
echo comet://extensions (veya chrome://extensions) sayfasini acip
echo "Paketlenmemis oge yukle" ile su klasoru secin:
echo %~dp0extension
echo.
pause
