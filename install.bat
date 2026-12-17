@echo off
cd /d %~dp0
echo ========================================
echo  WorkFlow Manager - Abhaengigkeiten installieren
echo  (nur beim allerersten Mal noetig, bzw.
echo   wenn sich package.json geaendert hat)
echo ========================================
echo.
npm install
echo.
pause
