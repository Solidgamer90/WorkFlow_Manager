@echo off
setlocal
cd /d "%~dp0"
echo ========================================
echo  WorkFlow Manager - Bauen UND Update-Paket erstellen
echo ========================================
echo.
echo Optionen werden an publish-update.js weitergegeben, z.B.:
echo   build-and-publish-update.bat --legacy     (Uebergangsversion 3.32.x)
echo   build-and-publish-update.bat --runtime    (Electron/native Module geaendert)
echo Fuer ein grosses Update gibt es auch build-and-publish-runtime-update.bat.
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
echo.
echo Schritt 1/2: npm run build
echo.
call npm run build
if errorlevel 1 (
    echo.
    echo Build fehlgeschlagen - Abbruch.
    pause
    exit /b 1
)

echo.
echo Schritt 2/2: Update-Paket erstellen
echo.
set "CONFIGPATH=C:\Users\lutte\Desktop\Updates\WorkFlow Manager"
echo Das Paket wird lokal hier erstellt (Unterordner "update"): %CONFIGPATH%
echo Den Inhalt danach von Hand in den Update-Ordner auf dem Laufwerk kopieren.
echo.
call npm run publish-update -- "%CONFIGPATH%" %MANDFLAG% %GHFLAG% %*
if errorlevel 1 (
    echo.
    echo Paket-Erstellung fehlgeschlagen - bitte Meldung oben pruefen.
    pause
    exit /b 1
)
echo.
echo Fertig. Fuer das Netzlaufwerk bitte die Kopier-Reihenfolge oben beachten (manifest.json zuletzt).
pause
endlocal
