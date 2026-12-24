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
echo Pflichtupdate? Aeltere Versionen werden gesperrt, bis sie aktualisiert sind.
set "MANDFLAG="
choice /c JN /n /m "Pflichtupdate? [J/N] "
if not errorlevel 1 goto mandok
if errorlevel 2 goto mandok
set "MANDFLAG=--mandatory"
:mandok
echo.
echo Auch als GitHub-Release veroeffentlichen (Update-Quelle GitHub)?
echo   Dafuer muss gh angemeldet sein und der Signaturschluessel vorhanden sein.
set "GHFLAG="
choice /c JN /n /m "Auf GitHub veroeffentlichen? [J/N] "
if not errorlevel 1 goto ghok
if errorlevel 2 goto ghok
echo.
echo Zuerst gesperrt hochladen? Die Nutzer sehen das Update dann erst, wenn du es
echo freigibst. Den Befehl zum Freigeben zeigt das Skript am Ende an.
rem Nur ein klares N veroeffentlicht sofort, bei einem Abbruch bleibt es gesperrt.
set "GHFLAG=--github --gesperrt"
choice /c JN /n /m "Gesperrt hochladen? [J/N] "
if errorlevel 3 goto ghok
if errorlevel 2 set "GHFLAG=--github"
:ghok

set "FLAGS="
if "%ART%"=="2" set "FLAGS=--runtime"
if "%ART%"=="3" set "FLAGS=--legacy"
if defined MANDFLAG set "FLAGS=%FLAGS% %MANDFLAG%"
if defined GHFLAG set "FLAGS=%FLAGS% %GHFLAG%"

echo.
call npm run publish-update -- "%CONFIGPATH%" %FLAGS%
echo.
pause
