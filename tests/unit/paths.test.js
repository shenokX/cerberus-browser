'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const paths = require('../../src/main/paths');

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value), 'utf8');
}

test('migrateLegacyDataDir переносит метаданные и не копирует сессии и cookies', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-paths-'));
  const legacy = path.join(root, 'KedrBrowser');
  const profileId = '11111111-1111-4111-8111-111111111111';
  const legacyProfile = path.join(legacy, 'profiles', profileId);
  writeJson(path.join(legacy, 'app.json'), { theme: 'dark', searchEngine: 'yandex' });
  writeJson(path.join(legacyProfile, 'profile.json'), {
    id: profileId,
    name: 'Работа',
    color: 'ocean',
    icon: 'briefcase',
  });
  writeJson(path.join(legacyProfile, 'history.json'), {
    schemaVersion: 1,
    entries: [{ id: 'h1', url: 'https://example.com/' }],
  });
  writeJson(path.join(legacyProfile, 'bookmarks.json'), {
    schemaVersion: 1,
    items: [{ id: 'b1', url: 'https://example.com/' }],
  });
  writeJson(path.join(legacyProfile, 'downloads.json'), {
    schemaVersion: 1,
    items: [{ id: 'd1', filename: 'file.zip' }],
  });
  writeJson(path.join(legacyProfile, 'session.json'), { windows: [{ id: 'w1' }] });
  fs.mkdirSync(path.join(legacy, 'Partitions', 'profile-test'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'Partitions', 'profile-test', 'Cookies'), 'cookie', 'utf8');

  const previousLocalAppData = process.env.LOCALAPPDATA;
  const previousCerberusDir = process.env.CERBERUS_DATA_DIR;
  const previousKedrDir = process.env.KEDR_DATA_DIR;
  process.env.LOCALAPPDATA = root;
  delete process.env.CERBERUS_DATA_DIR;
  delete process.env.KEDR_DATA_DIR;
  try {
    const target = path.join(root, 'Cerberus');
    const result = paths.migrateLegacyDataDir(target);
    assert.deepEqual(result, { profiles: 1, bookmarks: 1, history: 1 });
    assert.ok(fs.existsSync(path.join(target, 'app.json')));
    assert.ok(fs.existsSync(path.join(target, 'profiles', profileId, 'profile.json')));
    assert.ok(fs.existsSync(path.join(target, 'profiles', profileId, 'history.json')));
    assert.ok(fs.existsSync(path.join(target, 'profiles', profileId, 'bookmarks.json')));
    assert.ok(fs.existsSync(path.join(target, 'profiles', profileId, 'downloads.json')));
    assert.equal(fs.existsSync(path.join(target, 'profiles', profileId, 'session.json')), false);
    assert.equal(fs.existsSync(path.join(target, 'Partitions')), false);
    assert.ok(fs.existsSync(path.join(legacyProfile, 'profile.json')), 'каталог Kedr не изменён');
    assert.equal(paths.migrateLegacyDataDir(target), null, 'повторный перенос не выполняется');
  } finally {
    if (previousLocalAppData === undefined) {
      delete process.env.LOCALAPPDATA;
    } else {
      process.env.LOCALAPPDATA = previousLocalAppData;
    }
    if (previousCerberusDir === undefined) {
      delete process.env.CERBERUS_DATA_DIR;
    } else {
      process.env.CERBERUS_DATA_DIR = previousCerberusDir;
    }
    if (previousKedrDir === undefined) {
      delete process.env.KEDR_DATA_DIR;
    } else {
      process.env.KEDR_DATA_DIR = previousKedrDir;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
