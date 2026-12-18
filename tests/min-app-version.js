/**
 * Test der Mindestversion (Pflichtupdate ueber GitHub) in USERS.sqlite.
 * Laeuft im Electron-Prozess (natives SQLCipher-Modul):  npm run test:min-version
 */
const { app } = require('electron');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');

app.whenReady().then(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfm-minver-'));
    let usersDb = null;
    try {
        usersDb = db.initUsersDatabase(path.join(dir, 'USERS.sqlite'), crypto.randomBytes(32).toString('hex'));
        assert.strictEqual(db.getMinAppVersion(usersDb), null, 'anfangs keine Mindestversion');
        assert.strictEqual(await db.raiseMinAppVersion(usersDb, '3.51.0'), true);
        assert.strictEqual(db.getMinAppVersion(usersDb), '3.51.0');
        assert.strictEqual(await db.raiseMinAppVersion(usersDb, '3.50.0'), false, 'sinkt nie');
        assert.strictEqual(await db.raiseMinAppVersion(usersDb, '3.51.0'), false, 'gleicher Wert aendert nichts');
        assert.strictEqual(db.getMinAppVersion(usersDb), '3.51.0');
        assert.strictEqual(await db.raiseMinAppVersion(usersDb, '3.100.0'), true, 'numerisch, nicht textlich, verglichen');
        assert.strictEqual(db.getMinAppVersion(usersDb), '3.100.0');
        await assert.rejects(() => db.raiseMinAppVersion(usersDb, 'abc'), /Ungültige/);
        console.log('min-app-version: alle Tests bestanden');
        usersDb.close();
        fs.rmSync(dir, { recursive: true, force: true });
        app.exit(0);
    } catch (err) {
        console.error(err);
        try { if (usersDb) usersDb.close(); } catch (e) { /* ignorieren */ }
        app.exit(1);
    }
});
