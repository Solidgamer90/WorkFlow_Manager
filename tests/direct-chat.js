// Direktchats zwischen zwei Konten: echte verschluesselte Chat-Datenbank, die
// Handler aus main.js und die echte Oberflaeche.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const db_ = require('../db');
const { createChatNotice, createNoticeState } = require('../chatNotice');

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`PASS: ${name}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-chat-test-'));
app.setPath('userData', path.join(dir, 'userData'));

app.whenReady().then(async () => {
    let chatDb, accountsDb, win;
    let exitCode = 0;
    try {
        const key = crypto.randomBytes(32).toString('hex');
        chatDb = await db_.initChatDatabase(path.join(dir, 'Chat.sqlite'), key);
        accountsDb = await db_.initAccountsDatabase(path.join(dir, 'accounts.sqlite'));
        const addAccount = (username) => db_.createAccount(accountsDb, { username, password: 'geheim123', dbKeyBuffer: Buffer.from(key, 'hex') });
        for (const name of ['anna', 'ben', 'carl']) await addAccount(name);

        let admin = false;
        let chatEnabled = true;
        const readOnly = new Set();
        let rightsBroken = false;
        const context = vm.createContext({
            ipcMain, console, Buffer, db: null, chatDb, accountsDb, dbFunctions: db_, databaseKey: key, currentConfig: {},
            me: 'anna',
            getCurrentUsername: () => context.me,
            loadConfigReadOnly: () => ({ chatEnabled }),
            requireAccount: async (name) => {
                const row = await db_.getAccount(accountsDb, name);
                if (!row) throw new Error('Konto nicht gefunden.');
                return row;
            },
            userRights: { getAccountRights: (db, row) => ({ canWrite: !readOnly.has(row.username) }) },
            getOwnAccountRights: async () => {
                if (rightsBroken) throw new Error('disk I/O error');
                return { canWrite: !readOnly.has(context.me) };
            },
            createUserError: (message) => new Error(message),
            requireAdminSession: async () => { if (!admin) throw new Error('Admin Level erforderlich'); },
            assertPasswordLength: () => {}, saveAccountRights: async () => {},
            safeDbCall: async (fn) => { try { return { success: true, data: await fn() }; } catch (e) { return { success: false, error: e.message }; } }
        });
        const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
        for (const name of ['canUseChat', 'requireChatAccess']) {
            vm.runInContext(source.match(new RegExp(`async function ${name}\\([\\s\\S]*?\\n\\}`))[0], context);
        }
        for (const channel of ['chat:list', 'chat:send', 'chat:users', 'chat:markRead', 'chat:deleteDirect', 'chat:clear', 'accounts:create']) {
            const match = source.match(new RegExp(`ipcMain\\.handle\\('${channel}'[\\s\\S]*?\\n\\}\\);`));
            assert.ok(match, `Handler ${channel} nicht gefunden`);
            vm.runInContext(match[0], context);
        }

        win = new BrowserWindow({
            width: 1400, height: 900, show: false,
            webPreferences: { preload: path.join(__dirname, 'direct-chat-preload.js'), contextIsolation: false, sandbox: false, backgroundThrottling: false }
        });
        const errors = [];
        win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
        const page = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
        // Anderes Konto = App neu gestartet (wie nach dem Abmelden).
        const login = async (name) => {
            context.me = name;
            await win.loadFile(path.join(__dirname, '..', 'workflow-manager.html'));
            await wait(1200);
            await page(`window.pause = () => new Promise(r => setTimeout(r, 250)); await loadChatMessages();`);
        };
        const state = () => page(`return {
            badge: document.getElementById('chatNewBadge').classList.contains('hidden') ? 0 : Number(document.getElementById('chatNewBadge').textContent),
            tabs: [...document.querySelectorAll('.chat-tab')].map(t => t.firstChild.firstChild.textContent),
            active: activeChatTab,
            texts: [...document.querySelectorAll('#chatMessagesList .break-words:not(span)')].map(e => e.textContent)
        }`);
        const open = (name) => page(`if (chatCollapsed) toggleChatCollapse();
            document.getElementById('chatNewDirectBtn').click(); await pause();
            [...document.querySelectorAll('#chatUserPicker button')].find(b => b.textContent === '${name}').click(); await pause();`);
        const write = (text) => page(`document.getElementById('chatMessageInput').value = ${JSON.stringify(text)}; await sendChatMessage(); await pause();`);
        const tabClick = (index, button = 0) => page(`document.querySelectorAll('.chat-tab')[${index}].children[${button}].click(); await pause();`);

        await test('Auswahlliste zeigt alle Konten ausser dem eigenen', async () => {
            await login('anna');
            const names = await page(`toggleChatCollapse(); document.getElementById('chatNewDirectBtn').click(); await pause();
                return [...document.querySelectorAll('#chatUserPicker button')].map(b => b.textContent)`);
            assert.deepEqual(names, ['ben', 'carl']);
        });

        await test('Namenssuche: filtert, Anfang zuerst, Enter oeffnet, Escape schliesst', async () => {
            await login('anna');
            const r = await page(`const $ = id => document.getElementById(id), o = {};
                const names = () => [...document.querySelectorAll('#chatUserPicker button')].map(b => b.textContent);
                const type = text => { $('chatUserSearch').value = text; $('chatUserSearch').dispatchEvent(new Event('input')); };
                const key = k => $('chatUserSearch').dispatchEvent(new KeyboardEvent('keydown', { key: k }));
                const isOpen = () => !$('chatUserPicker').classList.contains('hidden');
                toggleChatCollapse(); $('chatNewDirectBtn').click(); await pause();
                o.fokus = document.activeElement.id;
                key('Enter'); o.enterOhneText = [isOpen(), activeChatTab];
                chatUserNames = ['Robert', 'Bernd', 'Albert', '<b>x'];
                type(' BER '); o.treffer = names();
                type('<b>'); o.html = [names(), document.querySelectorAll('#chatUserList b').length];
                type('zzz'); o.keiner = [names(), $('chatUserList').textContent]; key('Enter'); o.enterOhneTreffer = isOpen();
                key('Escape'); o.escape = [isOpen(), document.activeElement.id];
                $('chatNewDirectBtn').click(); await pause(); o.neu = [$('chatUserSearch').value, names()];
                type('ar'); key('Enter'); await pause(); o.enter = [isOpen(), activeChatTab];
                closeChatTab('carl'); await pause();
                return o;`);
            assert.deepEqual(r, {
                fokus: 'chatUserSearch', enterOhneText: [true, ''], treffer: ['Bernd', 'Robert', 'Albert'], html: [['<b>x'], 0],
                keiner: [[], 'Kein passender Name.'], enterOhneTreffer: true, escape: [false, 'chatMessageInput'],
                neu: ['', ['ben', 'carl']], enter: [false, 'carl']
            });
            await login('anna');
        });

        await test('Smileys: an der Schreibmarke einfuegen, senden, Escape und Klick daneben', async () => {
            const r = await page(`const $ = id => document.getElementById(id), o = {}, input = $('chatMessageInput');
                if (chatCollapsed) toggleChatCollapse();
                const isOpen = () => $('chatEmojiPanel').offsetHeight > 0;
                const pick = e => [...document.querySelectorAll('#chatEmojiPanel button')].find(b => b.textContent === e).click();
                const esc = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                const top = () => [$('chatMessagesList').getBoundingClientRect().height, input.getBoundingClientRect().top].join();
                const before = top();
                $('chatEmojiBtn').click(); o.auf = [isOpen(), before === top(), document.activeElement.id];
                const box = $('chatEmojiPanel').getBoundingClientRect(), list = $('chatMessagesList').getBoundingClientRect();
                o.passt = box.top >= list.top && box.left >= list.left - 1 && box.right <= list.right + 1;
                input.value = 'Hallo Ben'; input.setSelectionRange(5, 5);
                pick('👍'); pick('😀'); o.text = input.value; o.bleibtOffen = isOpen();
                esc(); o.escape = [isOpen(), chatCollapsed];
                $('chatEmojiBtn').click(); $('chatMessagesList').click(); o.daneben = isOpen();
                $('chatEmojiBtn').click(); await sendChatMessage(); await pause();
                o.gesendet = [isOpen(), input.value, document.querySelector('#chatMessagesList > div:last-child .text-gray-700').textContent];
                $('chatEmojiBtn').click(); input.value = 'x'.repeat(499); input.setSelectionRange(499, 499);
                pick('👍'); o.voll = input.value.length;
                input.value = ''; esc(); esc(); o.zweitesEscape = chatCollapsed;
                return o;`);
            assert.deepEqual(r, {
                auf: [true, true, 'chatMessageInput'], passt: true, text: 'Hallo👍😀 Ben', bleibtOffen: true,
                escape: [false, false], daneben: false, gesendet: [false, '', 'Hallo👍😀 Ben'], voll: 499, zweitesEscape: true
            });
            await db_.clearChat(chatDb);
            await login('anna');
        });

        await test('Datensatz teilen: Empfaenger waehlen, Kennung im Entwurf, erst Enter sendet', async () => {
            const r = await page(`const $ = id => document.getElementById(id), o = {}, input = $('chatMessageInput');
                await performLoadDataset('BC-1001');
                if (!chatCollapsed) toggleChatCollapse();
                input.value = 'Team-Entwurf';
                o.knopf = $('shareDatasetBtn').offsetWidth > 0;
                $('shareDatasetBtn').click(); await pause();
                o.auswahl = [$('chatShareHint').textContent, [...document.querySelectorAll('#chatUserList button')].map(b => b.textContent)];
                $('chatUserSearch').value = 'be'; $('chatUserSearch').dispatchEvent(new Event('input'));
                $('chatUserSearch').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); await pause();
                o.entwurf = [activeChatTab, input.value, document.activeElement.id, document.querySelectorAll('.chat-ref').length];
                input.value += 'schau <b>mal</b>'; await sendChatMessage(); await pause();
                const last = document.querySelector('#chatMessagesList > div:last-child .text-gray-700');
                o.gesendet = [last.textContent, last.querySelector('.chat-ref').dataset.barcode, last.querySelectorAll('b').length];
                $('chatNewDirectBtn').click(); await pause();
                o.normal = [$('chatShareHint').offsetHeight, [...document.querySelectorAll('#chatUserList button')].map(b => b.textContent)];
                await switchChatTab(''); o.team = input.value;
                $('shareDatasetBtn').click(); await pause(); document.querySelector('#chatUserList button').click(); await pause();
                o.anTeam = [activeChatTab, input.value];
                input.value = '';
                return o;`);
            assert.deepEqual(r, {
                knopf: true, auswahl: ['Datensatz BC-1001 teilen mit:', ['Team (alle)', 'ben', 'carl']],
                entwurf: ['ben', '#[BC-1001] ', 'chatMessageInput', 0], gesendet: ['BC-1001 schau <b>mal</b>', 'BC-1001', 0],
                normal: [0, ['ben', 'carl']], team: 'Team-Entwurf', anTeam: ['', 'Team-Entwurf #[BC-1001] ']
            });
            await login('ben');
            const b = await page(`const $ = id => document.getElementById(id), o = {}, toasts = [];
                showToast = t => toasts.push(t);
                toggleChatCollapse(); await switchChatTab('anna'); await pause();
                const chip = () => document.querySelector('.chat-ref');
                await performLoadDataset('TEST1'); await selectEntry(103);
                $('edit_title').value += ' geändert'; chip().click(); await pause();
                o.gefragt = [!$('unsavedEntryChangesModal').classList.contains('hidden'), currentBarcode];
                chip().click(); await pause(); o.fensterOffen = toasts.at(-1);
                cancelLeaveEntry(); o.abgebrochen = [currentBarcode, $('barcodeInput').value === 'BC-1001'];
                $('edit_title').value = currentDataset.eintraege.find(e => e.id === 103).title;
                chip().click(); await pause(); o.offen = [currentBarcode, $('barcodeInput').value];
                onAdminLevelActivated(); switchView('admin'); chip().click(); await pause();
                o.ausEinstellungen = [!$('view-main').classList.contains('hidden'), currentBarcode];
                openChatRef('WEG'); await pause(); o.weg = [toasts.at(-1), currentBarcode];
                return o;`);
            assert.deepEqual(b, {
                gefragt: [true, 'TEST1'], fensterOffen: 'Bitte zuerst das offene Fenster schließen.', abgebrochen: ['TEST1', false],
                offen: ['BC-1001', 'BC-1001'], ausEinstellungen: [true, 'BC-1001'],
                weg: ['Datensatz „WEG“ gibt es nicht. Er wurde vielleicht gelöscht oder umbenannt.', 'BC-1001']
            });
            await login('anna');
        });

        await test('Datensatz teilen: Vorschlaege beim Tippen von #, Sonderzeichen in der Kennung', async () => {
            const r = await page(`const $ = id => document.getElementById(id), o = {}, input = $('chatMessageInput');
                if (chatCollapsed) toggleChatCollapse(); input.focus();
                const isOpen = () => $('chatRefPanel').offsetHeight > 0;
                const type = async text => { input.value = text; input.setSelectionRange(text.length, text.length); input.dispatchEvent(new Event('input')); await pause(); };
                const key = k => { const e = new KeyboardEvent('keydown', { key: k, cancelable: true }); input.dispatchEvent(e); return e.defaultPrevented; };
                const list = () => [...$('chatRefPanel').children].map(b => b.textContent);
                await type('Nr. 10'); o.ohneRaute = isOpen();
                await type('Schau #bc-100'); o.liste = [list().length, list()[0]];
                o.enterSendet = !key('Enter'); key('ArrowDown'); key('ArrowDown'); o.enterWaehlt = [key('Enter'), input.value, isOpen()];
                await type('#test1'); o.genau = [key('Enter'), input.value];
                await type('#1003'); key('Tab'); o.tab = input.value;
                await type('#bc'); key('Escape'); o.escape = [isOpen(), chatCollapsed];
                await type('#zzz'); o.keine = isOpen();
                const odd = 'A]\\\\"<i>x'; const box = document.createElement('div'); box.innerHTML = chatMessageHtml('x ' + chatRefToken(odd) + ' y #[] #1 [2]');
                o.sonder = [box.textContent === 'x ' + odd + ' y #[] #1 [2]', box.querySelector('.chat-ref').dataset.barcode === odd, box.querySelectorAll('.chat-ref').length];
                input.value = ''; return o;`);
            assert.deepEqual(r, {
                ohneRaute: false, liste: [8, 'BC-1001'], enterSendet: true, enterWaehlt: [true, 'Schau #[BC-1002] ', false],
                genau: [true, '#[TEST1] '], tab: '#[BC-1003] ', escape: [false, false], keine: false, sonder: [true, true, 1]
            });
            await db_.clearDirectChat(chatDb, 'anna', 'ben');
            await login('anna');
        });

        await test('Chat deaktiviert: Chat-Symbol und Teilen-Knopf verschwinden und kommen wieder', async () => {
            const shown = () => page(`await loadChatMessages(); await pause();
                return [document.getElementById('chatHeaderBtn').offsetWidth > 0, document.getElementById('shareDatasetBtn').offsetWidth > 0];`);
            await page(`await performLoadDataset('BC-1001');`);
            assert.deepEqual(await shown(), [true, true]);
            chatEnabled = false;
            assert.deepEqual(await shown(), [false, false]);
            chatEnabled = true;
            assert.deepEqual(await shown(), [true, true]);
            await login('anna');
        });

        await test('Hinweis zur Vertraulichkeit: Klick auf das i zeigt ihn, ohne etwas zu verschieben', async () => {
            const r = await page(`const $ = id => document.getElementById(id);
                if (chatCollapsed) toggleChatCollapse();
                const shown = () => $('chatInfoText').offsetWidth > 0, top = () => $('chatMessagesList').getBoundingClientRect().top;
                const before = top(), o = [shown()];
                $('chatInfoBtn').click(); o.push(shown(), top() === before, /verschlüsselt.*keine vertraulichen/.test($('chatInfoText').textContent));
                $('chatInfoBtn').click(); o.push(shown());
                toggleChatCollapse();
                return o;`);
            assert.deepEqual(r, [false, true, true, true, false]);
        });

        await test('Mehrere Direktchats als Reiter, Nachrichten getrennt', async () => {
            await open('ben'); await write('nur fuer ben <img src=x onerror=window.__xss=1>');
            await open('carl'); await write('nur fuer carl');
            assert.deepEqual((await state()).tabs, ['Team', 'ben', 'carl']);
            assert.deepEqual((await state()).texts, ['nur fuer carl']);
            await tabClick(1);
            assert.deepEqual((await state()).texts, ['nur fuer ben <img src=x onerror=window.__xss=1>']);
            assert.equal(await page(`return window.__xss || 0`), 0);
            await tabClick(0);
            await write('an alle');
            assert.deepEqual((await state()).texts, ['an alle']);
            // Aeltere Versionen lesen nur chat_messages: dort darf nichts Privates stehen.
            assert.deepEqual(chatDb.prepare('SELECT message FROM chat_messages').all().map(r => r.message), ['an alle']);
        });

        await test('Entwurf bleibt in seinem Reiter', async () => {
            await tabClick(1);
            await page(`document.getElementById('chatMessageInput').value = 'privater Entwurf'`);
            await tabClick(0);
            assert.equal(await page(`return document.getElementById('chatMessageInput').value`), '');
            await tabClick(1);
            assert.equal(await page(`return document.getElementById('chatMessageInput').value`), 'privater Entwurf');
            await page(`document.getElementById('chatMessageInput').value = ''`);
        });

        await test('X schliesst den Reiter, beim erneuten Oeffnen sind die Nachrichten da', async () => {
            await tabClick(1, 1);
            assert.deepEqual((await state()).tabs, ['Team', 'carl']);
            assert.equal((await state()).active, '');
            await open('ben');
            assert.equal((await state()).texts.length, 1);
        });

        await test('Empfaenger sieht Reiter und Zaehler von selbst, nur die eigenen Nachrichten', async () => {
            await login('ben');
            const s = await state();
            assert.deepEqual(s.tabs, ['Team', 'anna']);
            assert.equal(s.badge, 1);
            assert.equal(s.active, '');
            await page(`toggleChatCollapse(); await pause();`);
            assert.equal((await state()).badge, 1, 'Team-Reiter offen: Direktnachricht bleibt ungelesen');
            await tabClick(1);
            assert.equal((await state()).badge, 0);
            assert.deepEqual((await state()).texts, ['nur fuer ben <img src=x onerror=window.__xss=1>']);
            await write('Antwort');
        });

        await test('Gelesen bleibt gelesen, auch nach Neustart', async () => {
            await login('ben');
            assert.equal((await state()).badge, 0);
            await login('anna');
            assert.equal((await state()).badge, 1, 'die Antwort ist neu');
        });

        await test('Geschlossener Reiter erscheint erst bei neuer Nachricht wieder', async () => {
            await page(`toggleChatCollapse(); closeChatTab('ben'); await pause(); await loadChatMessages();`);
            assert.ok(!(await state()).tabs.includes('ben'));
            await db_.addDirectMessage(chatDb, { sender: 'ben', recipient: 'anna', message: 'noch was' });
            await page(`await loadChatMessages(); await pause();`);
            assert.ok((await state()).tabs.includes('ben'));
        });

        await test('Schliessen waehrend einer laufenden Abfrage: Reiter bleibt zu', async () => {
            await page(`document.getElementById('chatMessageInput').blur();
                const running = loadChatMessages(); closeChatTab('ben'); await running; await pause();`);
            assert.ok(!(await state()).tabs.includes('ben'));
        });

        await test('Loeschen ohne Admin, nur nach Rueckfrage; Team und andere Chats bleiben', async () => {
            await page(`isAdminLevelActive = false; updateAdminLevelUI();`);
            await open('ben');
            await page(`document.getElementById('chatDirectDeleteBtn').click(); await pause();`);
            const before = (await db_.getDirectMessages(chatDb, 'anna', 'ben')).length;
            assert.ok(before > 0, 'vor der Bestaetigung darf nichts geloescht sein');
            assert.match(await page(`return document.getElementById('clearChatText').textContent`), /ben.*beide/);
            await page(`await executeClearChat(); await pause();`);
            assert.ok(!(await state()).tabs.includes('ben'));
            assert.equal((await db_.getDirectMessages(chatDb, 'ben', 'anna')).length, 0);
            assert.equal((await db_.getDirectMessages(chatDb, 'anna', 'carl')).length, 1);
            assert.equal((await db_.getChatMessages(chatDb)).length, 1);
        });

        await test('Loescht der andere, schliesst sich der offene Reiter; ein leerer neuer bleibt', async () => {
            await db_.addDirectMessage(chatDb, { sender: 'ben', recipient: 'anna', message: 'hallo' });
            await open('ben');
            await page(`await loadChatMessages();`);
            assert.equal((await state()).active, 'ben');
            await db_.clearDirectChat(chatDb, 'ben', 'anna');
            await page(`await loadChatMessages(); await pause();`);
            const s = await state();
            assert.equal(s.active, '');
            assert.ok(!s.tabs.includes('ben'));
            assert.deepEqual(s.texts, ['an alle']);
            assert.match(await page(`return document.getElementById('toastMsg').textContent`), /ben wurde gelöscht/);
            await open('ben');
            await page(`await loadChatMessages(); await loadChatMessages(); await pause();`);
            assert.equal((await state()).active, 'ben');
        });

        await test('Team-Chat loeschen: nur mit Admin, Direktchats bleiben', async () => {
            const clear = () => page(`return (await electronAPI.chat.clear()).success`);
            assert.equal(await clear(), false);
            admin = true;
            assert.equal(await clear(), true);
            assert.equal((await db_.getChatMessages(chatDb)).length, 0);
            assert.equal((await db_.getDirectMessages(chatDb, 'anna', 'carl')).length, 1);
        });

        await test('Ohne gueltigen Empfaenger wird nichts gesendet', async () => {
            const send = (partner) => page(`return (await electronAPI.chat.send({ message: 'x', partner: ${JSON.stringify(partner)} })).success`);
            assert.equal(await send('niemand'), false);
            assert.equal(await send('anna'), false);
        });

        await test('Neu angelegtes Konto erbt keine alten Direktchats', async () => {
            await db_.deleteAccount(accountsDb, 'carl');
            assert.equal((await page(`return (await electronAPI.chat.send({ message: 'x', partner: 'carl' })).success`)), false);
            assert.equal(await page(`return (await createAccountForTest({ username: 'carl', password: 'geheim123' })).success`), true);
            assert.deepEqual(await db_.getDirectMessages(chatDb, 'anna', 'carl'), []);
        });

        await test('Je Gespraech bleiben 200 Nachrichten', async () => {
            for (let i = 0; i < 205; i++) await db_.addDirectMessage(chatDb, { sender: 'anna', recipient: 'ben', message: `n${i}` });
            await db_.addDirectMessage(chatDb, { sender: 'anna', recipient: 'carl', message: 'bleibt' });
            const messages = await db_.getDirectMessages(chatDb, 'ben', 'anna');
            assert.equal(messages.length, 200);
            assert.equal(messages[0].message, 'n5');
            assert.equal((await db_.getDirectMessages(chatDb, 'anna', 'carl')).length, 1);
        });

        await test('Meldung: nur Neues, je Chat eine Zeile, weg sobald gelesen', async () => {
            const s = createNoticeState();
            const team = [{ id: 1, kuerzel: 'ben', message: 'alt' }];
            assert.equal(s.update({ me: 'anna', team }).added, false, 'Vorhandenes im Team-Chat nicht melden');
            const rows = [{ partner: 'ben', unread: 2, lastId: 5, message: 'zwei' }];
            const more = [...team, { id: 2, kuerzel: 'anna', message: 'eigene' }];
            assert.equal(s.update({ me: 'anna', team: more, direct: rows }).added, true);
            assert.deepEqual(s.list().map(e => [e.key, e.count]), [['ben', 2]]);
            assert.equal(s.update({ me: 'anna', team: more, direct: rows }).added, false, 'nicht doppelt');
            const newer = [...more, { id: 3, kuerzel: 'carl', message: 'hallo team' }];
            s.update({ me: 'anna', team: newer, direct: rows });
            assert.deepEqual(s.list().map(e => e.key).sort(), ['', 'ben']);
            s.viewed('');
            s.update({ me: 'anna', team: newer, direct: rows });
            assert.deepEqual(s.list().map(e => e.key), ['ben']);
            s.update({ me: 'anna', team: newer, direct: [] });
            assert.deepEqual(s.list(), [], 'gelesen oder geloescht');
            s.update({ me: 'anna', team: newer, direct: rows });
            assert.deepEqual(s.list(), [], 'schon gemeldet');
        });

        await test('Meldung: im Programm Gelesenes wird nicht mehr gemeldet', async () => {
            const s = createNoticeState();
            s.update({ me: 'anna' });
            const team = [{ id: 7, kuerzel: 'ben', message: 'x' }];
            s.seenTeam(7);
            assert.equal(s.update({ me: 'anna', team }).added, false);
            s.update({ me: 'anna', team: [...team, { id: 8, kuerzel: 'ben', message: 'y' }] });
            assert.equal(s.list().length, 1);
            s.seenTeam(8);
            assert.deepEqual(s.list(), []);
        });

        await test('Meldung: Klick stellt das Programm wieder her und oeffnet den Chat', async () => {
            const calls = [], handlers = {}, created = [];
            let focused = false, enabled = true, data;
            const main = {
                isDestroyed: () => false, isFocused: () => focused, isMinimized: () => true,
                restore: () => calls.push('restore'), show: () => calls.push('show'), moveTop: () => calls.push('moveTop'),
                focus: () => calls.push('focus'), flashFrame: (v) => calls.push(`flash:${v}`), on: () => {},
                webContents: { once: () => {}, send: (...args) => calls.push(args.join('|')) }
            };
            const FakeWindow = function () {
                const win = { destroyed: false, webContents: { send: () => {} }, on: () => {}, loadFile: () => {},
                    isDestroyed: () => win.destroyed, destroy: () => { win.destroyed = true; } };
                created.push(win);
                return win;
            };
            const notice = createChatNotice({
                electron: {}, BrowserWindow: FakeWindow, ipcMain: { handle: (c, f) => { handlers[c] = f; } },
                appDir: __dirname, load: async () => data, isEnabled: () => enabled, isDark: () => false
            });
            notice.start(main);
            const rows = (id) => ({ me: 'anna', team: [], direct: [{ partner: 'ben', unread: 1, lastId: id, message: 'x' }] });
            data = rows(1);
            await notice.check();
            assert.equal(created.length, 1);
            assert.ok(calls.includes('flash:true'));
            handlers['chatNotice:open']({ sender: created[0].webContents }, 'ben');
            assert.deepEqual(calls.slice(1), ['restore', 'show', 'moveTop', 'focus', 'chatNotice:openChat|ben']);
            assert.equal(created[0].destroyed, true);
            focused = true;
            notice.setView({ open: true, tab: 'ben' });
            data = rows(2);
            await notice.check();
            assert.equal(created.length, 1, 'keine Meldung fuer den sichtbaren Chat');
            focused = false;
            enabled = false;
            data = rows(3);
            await notice.check();
            assert.equal(created.length, 1, 'abgeschaltet');
            enabled = true;
            await notice.check();
            assert.equal(created.length, 1, 'beim Einschalten nichts Altes');
            data = rows(4);
            await notice.check();
            assert.equal(created.length, 2);
            data = { off: true };
            await notice.check();
            assert.equal(created[1].destroyed, true, 'Chat vom Admin abgeschaltet');
        });

        await test('Ungelesenes je Partner mit neuester Nachricht', async () => {
            await db_.addDirectMessage(chatDb, { sender: 'ben', recipient: 'carl', message: 'eins' });
            await db_.addDirectMessage(chatDb, { sender: 'ben', recipient: 'carl', message: 'zwei' });
            const rows = await db_.getUnreadDirect(chatDb, 'carl');
            const ben = rows.find(r => r.partner === 'ben');
            assert.deepEqual([ben.unread, ben.message], [2, 'zwei']);
            await db_.markDirectRead(chatDb, 'carl', 'ben', ben.lastId);
            assert.ok(!(await db_.getUnreadDirect(chatDb, 'carl')).some(r => r.partner === 'ben'));
        });

        await test('Aus der Meldung geoeffnet liegt der Chat ueber einem offenen Dialog', async () => {
            const onTop = () => page(`const b = document.getElementById('chatMessageInput').getBoundingClientRect();
                return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.id`);
            await page(`document.getElementById('termsModal').classList.add('hidden');
                if (!chatCollapsed) toggleChatCollapse();
                document.getElementById('allDatasetsModal').classList.remove('hidden');
                await openChatFromNotice(''); await pause();`);
            assert.equal(await onTop(), 'chatMessageInput');
            await page(`toggleChatCollapse(); toggleChatCollapse(); await pause();`);
            assert.notEqual(await onTop(), 'chatMessageInput', 'normal geoeffnet bleibt der Dialog vorn');
            await page(`document.getElementById('allDatasetsModal').classList.add('hidden')`);
        });

        await test('Direktchat aus der Meldung oeffnen laesst den Team-Chat ungelesen', async () => {
            await db_.addDirectMessage(chatDb, { sender: 'ben', recipient: 'anna', message: 'privat' });
            await db_.addChatMessage(chatDb, { kuerzel: 'ben', message: 'ans Team' });
            const r = await page(`if (!chatCollapsed) toggleChatCollapse(); await switchChatTab('', true);
                await loadChatMessages(); const seen = lastSeenChatMessageId;
                await openChatFromNotice('ben'); await pause();
                return [activeChatTab, chatCollapsed, lastSeenChatMessageId === seen, lastSeenChatMessageId < latestChatMessageId];`);
            assert.deepEqual(r, ['ben', false, true, true]);
            assert.deepEqual((await state()).texts.slice(-1), ['privat']);
        });

        await test('Nur Leserechte: kein Chat, Symbol ausgeblendet, nicht waehlbar', async () => {
            readOnly.add('ben');
            const users = () => page(`return (await electronAPI.chat.users()).data`);
            assert.ok(!(await users()).includes('ben'));
            const direct = await page(`return await electronAPI.chat.send({ kuerzel: 'anna', message: 'hallo', partner: 'ben' })`);
            assert.equal(direct.success, false, 'offener Direktchat an ein Konto mit Leserechten');
            assert.match(direct.error, /nur Leserechte/);
            await login('ben');
            assert.equal(await page(`return document.getElementById('chatHeaderBtn').classList.contains('hidden')`), true);
            assert.equal(await page(`return (await electronAPI.chat.send({ message: 'x' })).success`), false);
            assert.equal((await page(`return await electronAPI.chat.list()`)).data.enabled, false);
            readOnly.clear();
        });

        await test('Rechte kurz nicht lesbar: Chat bleibt offen', async () => {
            await login('anna');
            await page('if (chatCollapsed) toggleChatCollapse(); await loadChatMessages();');
            rightsBroken = true;
            const look = `await loadChatMessages(); return [chatCollapsed, document.getElementById('chatHeaderBtn').classList.contains('hidden')]`;
            assert.deepEqual(await page(look), [false, false]);
            rightsBroken = false;
            assert.deepEqual(await page(look), [false, false]);
        });

        await test('Keine Skriptfehler', async () => assert.deepEqual(errors.filter(e => !/Security|ERR_FILE/.test(e)), []));
        console.log(`${passed} Tests bestanden`);
    } catch (err) {
        console.error('FAIL:', err);
        exitCode = 1;
    } finally {
        if (win) win.destroy();
        if (chatDb) chatDb.close();
        if (accountsDb) accountsDb.close();
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* Windows haelt userData noch fest */ }
        app.exit(exitCode);
    }
});
