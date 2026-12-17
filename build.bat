@echo off
cd /d %~dp0
echo ========================================
echo  WorkFlow Manager - Build erstellen (npm run build)
echo ========================================
echo.
npm run build
echo.
echo ----------------------------------------
echo Fertig! Ergebnis liegt in: dist\win-unpacked\
echo (darin die Datei "Workflow Manager.exe")
echo ----------------------------------------
echo.
pause
