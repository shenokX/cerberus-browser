'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');
const AdmZip = require('adm-zip');

const {
  extractZipBuffer,
  extensionIdForPath,
  findManifestRoot,
  parseStoreId,
  permissionDetails,
} = require('../../src/main/extensions');

const fixture = path.join(__dirname, '..', 'fixtures', 'extension-v1');

test('permissionDetails объединяет и переводит разрешения', () => {
  const details = permissionDetails({
    permissions: ['storage', 'storage', 'tabs'],
    host_permissions: ['<all_urls>', 'https://example.com/*'],
    optional_permissions: ['alarms'],
    optional_host_permissions: ['http://*/*'],
  });
  assert.deepEqual(details.raw, [
    'storage',
    'tabs',
    '<all_urls>',
    'https://example.com/*',
    'alarms',
    'http://*/*',
  ]);
  assert.ok(details.labels.includes('Локальное хранилище'));
  assert.ok(details.labels.includes('Вкладки'));
  assert.ok(details.labels.includes('Доступ ко всем сайтам'));
  assert.ok(details.labels.includes('Доступ к сайтам: https://example.com/*'));
  assert.ok(details.labels.includes('Таймеры и пробуждение'));
  assert.equal(new Set(details.labels).size, details.labels.length);
});

test('permissionDetails сохраняет неизвестные разрешения', () => {
  const details = permissionDetails({ permissions: ['fontSettings', 'unknownThing'] });
  assert.deepEqual(details.raw, ['fontSettings', 'unknownThing']);
  assert.deepEqual(details.labels, ['fontSettings', 'unknownThing']);
  assert.deepEqual(permissionDetails({}).raw, []);
});

test('parseStoreId принимает идентификатор и только официальную ссылку магазина', () => {
  const id = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
  assert.equal(parseStoreId(id), id);
  assert.equal(parseStoreId(`  ${id}  `), id);
  assert.equal(
    parseStoreId(`https://chromewebstore.google.com/detail/dark-reader/${id}?hl=ru`),
    id,
  );
  assert.equal(parseStoreId(`https://chrome.google.com/webstore/detail/${id}`), id);
  for (const hostile of [
    `https://evil.test/detail/dark-reader/${id}`,
    `https://chromewebstore.google.com.evil.test/detail/dark-reader/${id}`,
    `http://chromewebstore.google.com/detail/dark-reader/${id}`,
    `https://chromewebstore.google.com/category/${id}`,
  ]) {
    assert.throws(() => parseStoreId(hostile), /Chrome Web Store/);
  }
  assert.throws(() => parseStoreId('dark reader'), /Chrome Web Store/);
  assert.throws(() => parseStoreId(''), /Chrome Web Store/);
});

test('extensionIdForPath стабилен и различается для путей', () => {
  const first = extensionIdForPath(fixture);
  assert.match(first, /^[a-p]{32}$/);
  assert.equal(extensionIdForPath(fixture), first);
  assert.notEqual(extensionIdForPath(path.join(fixture, '..')), first);
});

test('extensionIdForPath совпадает с алгоритмом Chromium на Windows', () => {
  const target = path.resolve(fixture);
  const normalized = process.platform === 'win32' ? target.replace(/^[a-z](?=:)/, (letter) => letter.toUpperCase()) : target;
  const bytes =
    process.platform === 'win32'
      ? Buffer.from(normalized, 'utf16le')
      : Buffer.from(normalized, 'utf8');
  const hash = crypto.createHash('sha256').update(bytes).digest();
  let expected = '';
  for (let index = 0; index < 16; index += 1) {
    expected += String.fromCharCode(97 + (hash[index] >> 4));
    expected += String.fromCharCode(97 + (hash[index] & 0x0f));
  }
  assert.equal(extensionIdForPath(fixture), expected);
  if (process.platform === 'win32') {
    const lowerDrive = `${target[0].toLowerCase()}${target.slice(1)}`;
    assert.equal(extensionIdForPath(lowerDrive), expected);
  }
});

test('findManifestRoot находит манифест в корне и во вложенной папке', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-manifest-'));
  assert.equal(findManifestRoot(dir), null);

  const nested = path.join(dir, 'package', 'extension');
  fs.mkdirSync(nested, { recursive: true });
  fs.copyFileSync(path.join(fixture, 'manifest.json'), path.join(nested, 'manifest.json'));
  assert.equal(findManifestRoot(dir), nested);

  fs.copyFileSync(path.join(fixture, 'manifest.json'), path.join(dir, 'manifest.json'));
  assert.equal(findManifestRoot(dir), dir);

  const ambiguous = path.join(dir, 'ambiguous');
  fs.mkdirSync(path.join(ambiguous, 'a'), { recursive: true });
  fs.mkdirSync(path.join(ambiguous, 'b'), { recursive: true });
  assert.equal(findManifestRoot(ambiguous), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('extractZipBuffer распаковывает расширение', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-extract-'));
  const zip = new AdmZip();
  zip.addLocalFolder(fixture);
  const target = path.join(dir, 'unpacked');
  extractZipBuffer(zip.toBuffer(), target);
  assert.equal(fs.existsSync(path.join(target, 'manifest.json')), true);
  assert.equal(fs.existsSync(path.join(target, 'sw.js')), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('extractZipBuffer блокирует выход за пределы каталога', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-slip-'));
  const data = Buffer.from('вредоносный файл');
  const fileName = Buffer.from('../evil.txt', 'utf8');
  const crc = zlib.crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(fileName.length, 26);
  const localRecord = Buffer.concat([local, fileName, data]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(fileName.length, 28);
  const centralRecord = Buffer.concat([central, fileName]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralRecord.length, 12);
  end.writeUInt32LE(localRecord.length, 16);
  const zip = Buffer.concat([localRecord, centralRecord, end]);

  assert.throws(
    () => extractZipBuffer(zip, path.join(dir, 'target')),
    /недопустимые пути/,
  );
  assert.equal(fs.existsSync(path.join(dir, 'evil.txt')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
