/**
 * Starter fuer "npm run preview": startet Electron mit preview.js und reicht
 * alle Optionen durch. Entfernt ELECTRON_RUN_AS_NODE (wird z.B. im
 * VS-Code-Terminal gesetzt) - sonst liefe Electron als reines Node und die
 * Vorschau koennte kein Fenster oeffnen. Gleiches Vorgehen wie
 * tests/run-electron-test.js.
 */
const path = require('path');
const { spawn } = require('child_process');

const electronPath = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [path.join(__dirname, 'preview.js'), ...process.argv.slice(2)], { env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code === null ? 1 : code));
