@echo off
cd /d %~dp0
echo ========================================
echo  Workflow Manager - Update-Paket erstellen
echo ========================================
echo.
echo Wichtig: Vorher einmal "build.bat" ausfuehren,
echo damit ein aktueller Build vorhanden ist.
echo.
echo Das Paket wird LOKAL erstellt. Den Inhalt des Ordners "update"
echo danach von Hand in den Update-Ordner auf dem Laufwerk kopieren
echo (manifest.json ZULETZT - die genaue Reihenfolge steht unten).
echo.
rem Festes Ziel (wie in build-and-publish-update.bat) - hier bei Bedarf aendern.
set "CONFIGPATH=C:\Users\lutte\Desktop\Updates\WorkFlow Manager"
echo Zielordner: %CONFIGPATH%

echo.
echo Welche Art von Update?
echo   [1] Klein   - nur app.asar (Normalfall)
echo   [2] Gross   - zusaetzlich kompletter Programmordner (Electron/Chromium/native Module)
echo   [3] Klein + Dateien fuer AELTERE Clients bis 3.31.x (--legacy, nur fuer die Uebergangsversion 3.32.x)
set /p ART="Auswahl (Enter = 1): "
echo.
echo Pflichtupdate? Laufende Instanzen bekommen die Frist, neu gestartete muessen sofort aktualisieren.
echo   Enter = kein Pflichtupdate, 0 = sofort fuer alle, 1-30 = Frist in Tagen
set /p MAND="Frist in Tagen (Enter = keine): "
echo.
echo Auch als GitHub-Release veroeffentlichen (Update-Quelle GitHub)?
echo   Dafuer muss gh angemeldet sein und der Signaturschluessel vorhanden sein.
choice /c JN /n /m "Auf GitHub veroeffentlichen? [J/N] "
set "GHFLAG="
if errorlevel 2 goto ghok
set "GHFLAG=--github"
:ghok

set "FLAGS="
if "%ART%"=="2" set "FLAGS=--runtime"
if "%ART%"=="3" set "FLAGS=--legacy"
if defined MAND set "FLAGS=%FLAGS% --mandatory=%MAND%"
if defined GHFLAG set "FLAGS=%FLAGS% %GHFLAG%"

echo.
call npm run publish-update -- "%CONFIGPATH%" %FLAGS%
echo.
pause
