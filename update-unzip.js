/**
 * Entpackt das Runtime-Paket (Zip) direkt in der App, ohne fremdes Programm:
 * tar.exe laesst sich auf manchen PCs nicht starten ("spawn UNKNOWN", z.B. durch
 * eine Sperrrichtlinie), das grosse Update brach dann ab.
 *
 * fs wird uebergeben, weil die App "original-fs" braucht - das normale fs von
 * Electron behandelt "app.asar" als Archiv statt als Datei.
 * Unterstuetzt: "gespeichert" und "deflate", ohne Zip64 und Verschluesselung.
 */
const path = require('path');
const zlib = require('zlib');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SIZE = 22;
const MAX_COMMENT = 0xffff;

async function readAt(handle, position, length) {
    const buffer = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
        const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
        if (bytesRead === 0) throw new Error('Das Zip ist unvollständig.');
        done += bytesRead;
    }
    return buffer;
}

async function readEntries(handle) {
    const { size } = await handle.stat();
    if (size < EOCD_SIZE) throw new Error('Das Zip ist unvollständig.');
    const tailLength = Math.min(size, EOCD_SIZE + MAX_COMMENT);
    const tail = await readAt(handle, size - tailLength, tailLength);
    let eocd = tail.length - EOCD_SIZE;
    while (eocd >= 0 && tail.readUInt32LE(eocd) !== EOCD_SIGNATURE) eocd--;
    if (eocd < 0) throw new Error('Das Zip hat kein Inhaltsverzeichnis.');

    const count = tail.readUInt16LE(eocd + 10);
    const directorySize = tail.readUInt32LE(eocd + 12);
    const directoryOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw new Error('Zip64 wird nicht unterstützt.');

    const directory = await readAt(handle, directoryOffset, directorySize);
    const entries = [];
    let pos = 0;
    for (let i = 0; i < count; i++) {
        if (pos + 46 > directory.length || directory.readUInt32LE(pos) !== CENTRAL_SIGNATURE) throw new Error('Das Inhaltsverzeichnis des Zips ist beschädigt.');
        const nameLength = directory.readUInt16LE(pos + 28);
        const entry = {
            name: directory.toString('utf8', pos + 46, pos + 46 + nameLength),
            encrypted: (directory.readUInt16LE(pos + 8) & 1) === 1,
            method: directory.readUInt16LE(pos + 10),
            crc: directory.readUInt32LE(pos + 16),
            compressedSize: directory.readUInt32LE(pos + 20),
            size: directory.readUInt32LE(pos + 24),
            offset: directory.readUInt32LE(pos + 42)
        };
        if (entry.encrypted || ![0, 8].includes(entry.method)) throw new Error(`Nicht unterstütztes Zip-Format bei ${entry.name}.`);
        if ([entry.compressedSize, entry.size, entry.offset].includes(0xffffffff)) throw new Error('Zip64 wird nicht unterstützt.');
        entries.push(entry);
        pos += 46 + nameLength + directory.readUInt16LE(pos + 30) + directory.readUInt16LE(pos + 32);
    }
    return entries;
}

// Zielpfad eines Eintrags; alles, was aus dem Zielordner herausfuehren koennte, wird abgelehnt.
function resolveEntry(destDir, name) {
    const parts = name.replace(/\/$/, '').split('/');
    if (parts.some(part => part === '' || part === '.' || part === '..' || /[\\:\0]/.test(part))) {
        throw new Error(`Unzulässiger Pfad im Zip: ${name}`);
    }
    return path.join(destDir, ...parts);
}

async function extractZip(fs, zipPath, destDir) {
    const handle = await fs.promises.open(zipPath, 'r');
    try {
        const entries = await readEntries(handle);
        // Erst alle Pfade pruefen, dann schreiben.
        const targets = entries.map(entry => resolveEntry(destDir, entry.name));

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const target = targets[i];
            if (entry.name.endsWith('/')) {
                await fs.promises.mkdir(target, { recursive: true });
                continue;
            }
            await fs.promises.mkdir(path.dirname(target), { recursive: true });

            const header = await readAt(handle, entry.offset, 30);
            if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new Error(`Das Zip ist beschädigt (${entry.name}).`);
            const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);

            let written = 0;
            let crc = 0;
            const check = new Transform({
                transform(chunk, encoding, callback) {
                    written += chunk.length;
                    if (written > entry.size) return callback(new Error(`Das Zip ist beschädigt (${entry.name}).`));
                    crc = zlib.crc32(chunk, crc);
                    callback(null, chunk);
                }
            });
            if (entry.compressedSize > 0) {
                const source = fs.createReadStream(zipPath, { start, end: start + entry.compressedSize - 1 });
                const steps = entry.method === 8 ? [source, zlib.createInflateRaw(), check] : [source, check];
                await pipeline(...steps, fs.createWriteStream(target));
            } else {
                await fs.promises.writeFile(target, '');
            }
            if (written !== entry.size || crc !== entry.crc) throw new Error(`Das Zip ist beschädigt (${entry.name}).`);
        }
    } finally {
        await handle.close();
    }
}

module.exports = { extractZip };
