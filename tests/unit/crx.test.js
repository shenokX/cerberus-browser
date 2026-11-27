'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { extensionIdFromKey, parseCrx3 } = require('../../src/main/crx');
const { packCrx3 } = require('../helpers/crx-pack');

const fixture = path.join(__dirname, '..', 'fixtures', 'extension-v1');

test('parseCrx3 проверяет подпись и возвращает ZIP', () => {
  const packed = packCrx3(fixture);
  const parsed = parseCrx3(packed.buffer);
  assert.equal(parsed.crxId, packed.id);
  assert.equal(parsed.crxId, extensionIdFromKey(packed.publicKey));
  assert.deepEqual(parsed.publicKey, packed.publicKey);
  assert.equal(parsed.zipBuffer.toString('binary', 0, 2), 'PK');
  assert.equal(parseCrx3(packed.buffer, packed.id).crxId, packed.id);
});

test('parseCrx3 отклоняет чужой ожидаемый идентификатор', () => {
  const packed = packCrx3(fixture);
  assert.throws(
    () => parseCrx3(packed.buffer, 'a'.repeat(32)),
    /Идентификатор расширения не совпадает/,
  );
});

test('parseCrx3 отклоняет изменённый архив', () => {
  const packed = packCrx3(fixture);
  const tampered = Buffer.from(packed.buffer);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => parseCrx3(tampered), /Подпись CRX не подтверждена/);
});

test('parseCrx3 отклоняет неверный формат и версию', () => {
  assert.throws(() => parseCrx3(Buffer.from('не crx')), /слишком мал/);
  const wrongMagic = Buffer.alloc(32);
  wrongMagic.write('Nope', 0, 'ascii');
  assert.throws(() => parseCrx3(wrongMagic), /не файл CRX/);

  const version2 = Buffer.alloc(32);
  version2.write('Cr24', 0, 'ascii');
  version2.writeUInt32LE(2, 4);
  assert.throws(() => parseCrx3(version2), /только подписанные файлы CRX3/);
});

test('parseCrx3 читает реальный файл из Chrome Web Store', () => {
  const storeFile = path.join(__dirname, '..', '..', '.test-output', 'store-test.crx');
  if (!fs.existsSync(storeFile)) {
    return;
  }
  const parsed = parseCrx3(fs.readFileSync(storeFile));
  assert.equal(parsed.crxId, 'eimadpbcbfnmbkopoojfekhnkhdbieeh');
  assert.equal(parsed.zipBuffer.toString('binary', 0, 2), 'PK');
});

test('parseCrx3 не оставляет временных файлов', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-crx-'));
  const packed = packCrx3(fixture);
  const target = path.join(dir, 'test.crx');
  fs.writeFileSync(target, packed.buffer);
  parseCrx3(fs.readFileSync(target), packed.id);
  assert.deepEqual(fs.readdirSync(dir), ['test.crx']);
  fs.rmSync(dir, { recursive: true, force: true });
});
