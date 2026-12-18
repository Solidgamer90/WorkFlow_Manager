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
echo Pflichtupdate? Laufende Instanzen bekommen die Frist, neu gestartete muessen sofort aktualisieren.
echo   Enter = kein Pflichtupdate, 0 = sofort fuer alle, 1-30 = Frist in Tagen
:askmand
set "MAND="
set /p MAND="Frist in Tagen (Enter = keine): "
set "MANDFLAG="
if not defined MAND goto mandok
echo %MAND%| findstr /r /x "[0-9][0-9]*" >nul
if errorlevel 1 goto mandbad
if %MAND% GTR 30 goto mandbad
set "MANDFLAG=--mandatory=%MAND%"
goto mandok
:mandbad
echo Bitte nur eine Zahl von 0 bis 30 eingeben.
goto askmand
:mandok
echo.
echo Auch als GitHub-Release veroeffentlichen (Update-Quelle GitHub)?
echo   Dafuer muss gh angemeldet sein und der Signaturschluessel vorhanden sein.
choice /c JN /n /m "Auf GitHub veroeffentlichen? [J/N] "
set "GHFLAG="
if errorlevel 2 goto ghok
set "GHFLAG=--github"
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
