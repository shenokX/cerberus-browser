'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const location = require('../../src/main/data-location');
const { extensionIdForPath } = require('../../src/main/extension-id');

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function withEnv(patch, task) {
  const previous = {};
  for (const key of Object.keys(patch)) {
    previous[key] = process.env[key];
    if (patch[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = patch[key];
    }
  }
  try {
    return task();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function seedDataDir(dataDir, profileId, externalDownload) {
  writeJson(path.join(dataDir, 'app.json'), {
    schemaVersion: 1,
    sharedExtensions: [
      {
        id: 'a'.repeat(32),
        name: 'Shared',
        sourcePath: path.join(dataDir, 'extensions', 'shared'),
      },
    ],
  });
  writeJson(path.join(dataDir, 'profiles', profileId, 'profile.json'), {
    id: profileId,
    name: 'Перенос',
    color: 'green',
    icon: 'work',
    extensions: [
      {
        id: 'b'.repeat(32),
        name: 'Local',
        sourcePath: path.join(dataDir, 'extensions', 'local'),
        enabled: true,
      },
    ],
  });
  writeJson(path.join(dataDir, 'profiles', profileId, 'session.json'), {
    schemaVersion: 1,
    windows: [{ id: 'w1', tabs: [{ id: 't1', url: 'https://example.com/' }] }],
  });
  writeJson(path.join(dataDir, 'profiles', profileId, 'history.json'), {
    schemaVersion: 1,
    entries: [{ id: 'h1', url: 'https://example.com/' }],
  });
  writeJson(path.join(dataDir, 'profiles', profileId, 'bookmarks.json'), {
    schemaVersion: 1,
    items: [{ id: 'b1', url: 'https://example.com/' }],
  });
  writeJson(path.join(dataDir, 'profiles', profileId, 'downloads.json'), {
    schemaVersion: 1,
    items: [{ id: 'd1', savePath: externalDownload, state: 'completed' }],
  });
  writeJson(path.join(dataDir, 'shared-passwords.json'), {
    schemaVersion: 1,
    items: [{ id: 'p1', site: 'example.com' }],
  });
  fs.mkdirSync(path.join(dataDir, 'Partitions', 'profile-test'), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'Partitions', 'profile-test', 'Cookies'),
    'cookie-data',
    'utf8',
  );
  fs.mkdirSync(path.join(dataDir, 'extensions', 'shared'), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'extensions', 'shared', 'manifest.json'),
    '{"name":"Shared","version":"1"}',
    'utf8',
  );
  fs.mkdirSync(path.join(dataDir, 'extensions', 'local'), { recursive: true });
  fs.writeFileSync(
    path.join(dataDir, 'extensions', 'local', 'manifest.json'),
    '{"name":"Local","version":"1"}',
    'utf8',
  );
}

test('resolveDataLocation учитывает override, portable и конфигурацию', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-location-config-'));
  try {
    withEnv(
      {
        CERBERUS_CONFIG_DIR: path.join(root, 'config'),
        CERBERUS_DATA_DIR: path.join(root, 'override'),
        PORTABLE_EXECUTABLE_DIR: undefined,
      },
      () => {
        const resolved = location.resolveDataLocation();
        assert.equal(resolved.source, 'override');
        assert.equal(resolved.dataDir, path.resolve(root, 'override'));
        assert.equal(resolved.configurable, false);
      },
    );
    withEnv(
      {
        CERBERUS_CONFIG_DIR: path.join(root, 'config'),
        CERBERUS_DATA_DIR: undefined,
        KEDR_DATA_DIR: undefined,
        PORTABLE_EXECUTABLE_DIR: root,
      },
      () => {
        const resolved = location.resolveDataLocation();
        assert.equal(resolved.source, 'portable');
        assert.equal(resolved.dataDir, path.join(root, 'CerberusData'));
        assert.equal(resolved.configurable, false);
      },
    );
    const configPath = path.join(root, 'config', 'data-location.json');
    withEnv(
      {
        CERBERUS_CONFIG_DIR: path.join(root, 'config'),
        CERBERUS_DATA_DIR: undefined,
        KEDR_DATA_DIR: undefined,
        PORTABLE_EXECUTABLE_DIR: undefined,
      },
      () => {
        location.writeLocationConfig({ dataDir: path.join(root, 'chosen') }, configPath);
        const resolved = location.resolveDataLocation();
        assert.equal(resolved.source, 'config');
        assert.equal(resolved.dataDir, path.join(root, 'chosen'));
        assert.equal(resolved.configurable, true);
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('configuredDataDirMissing замечает отсутствующую настроенную папку без создания', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-location-missing-'));
  try {
    const missing = path.join(root, 'external', 'Cerberus');
    const locationState = {
      dataDir: missing,
      source: 'config',
      configurable: true,
      pending: null,
    };
    assert.equal(location.configuredDataDirMissing(locationState), true);
    assert.equal(fs.existsSync(missing), false);
    assert.equal(
      location.configuredDataDirMissing({
        ...locationState,
        pending: { from: path.join(root, 'removed-source'), to: missing },
      }),
      true,
      'незавершённый перенос не должен приводить к созданию пустой папки',
    );
    assert.equal(fs.existsSync(missing), false);
    fs.mkdirSync(missing, { recursive: true });
    assert.equal(location.configuredDataDirMissing(locationState), false);
    assert.equal(
      location.configuredDataDirMissing({ ...locationState, pending: { from: root, to: missing } }),
      false,
    );
    assert.equal(
      location.configuredDataDirMissing({ ...locationState, source: 'override' }),
      false,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('validateDataLocationTarget отклоняет ту же, вложенную и родительскую папки', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-location-validate-'));
  try {
    const source = path.join(root, 'source');
    fs.mkdirSync(source, { recursive: true });
    assert.throws(() => location.validateDataLocationTarget(source, source), /уже используется/i);
    assert.throws(
      () => location.validateDataLocationTarget(source, path.join(source, 'inside')),
      /внутри текущей/i,
    );
    assert.throws(() => location.validateDataLocationTarget(source, root), /родительскую/i);
    assert.throws(
      () =>
        location.validateDataLocationTarget(
          source,
          path.join(root, 'config'),
          path.join(root, 'config', 'data-location.json'),
        ),
      /настройку расположения/i,
    );
    const externalDownload = path.join(root, 'external.zip');
    assert.ok(fs.existsSync(path.join(root, 'source')));
    fs.writeFileSync(externalDownload, 'x', 'utf8');
    assert.ok(location.validateDataLocationTarget(source, path.join(root, 'empty')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('migratePendingDataLocation копирует данные, переносит пути расширений и не удаляет источник', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-location-migrate-'));
  const previousConfigDir = process.env.CERBERUS_CONFIG_DIR;
  try {
    const source = path.join(root, 'old-data');
    const target = path.join(root, 'new-data');
    const externalDownload = path.join(root, 'downloads', 'file.zip');
    const configPath = path.join(root, 'config', 'data-location.json');
    const profileId = '11111111-1111-4111-8111-111111111111';
    seedDataDir(source, profileId, externalDownload);

    const prepared = location.prepareDataLocationChange({
      targetDir: target,
      dataDir: source,
      configPath,
    });
    assert.equal(prepared.current, source);
    assert.equal(prepared.target, target);
    const pendingConfig = readJson(configPath);
    assert.equal(pendingConfig.dataDir, source);
    assert.equal(pendingConfig.pending.to, target);
    assert.equal(fs.existsSync(target), false, 'до запуска миграции целевая папка не создаётся');

    const result = location.migratePendingDataLocation({
      dataDir: source,
      config: location.readLocationConfig(configPath),
      configPath,
    });
    assert.equal(result.migrated, true);
    assert.equal(result.from, source);
    assert.equal(result.to, target);
    assert.equal(result.profiles, 1);
    assert.ok(result.files >= 8);

    assert.ok(fs.existsSync(path.join(source, 'profiles', profileId, 'profile.json')));
    assert.ok(fs.existsSync(path.join(target, 'profiles', profileId, 'profile.json')));
    assert.ok(fs.existsSync(path.join(target, 'profiles', profileId, 'session.json')));
    assert.ok(fs.existsSync(path.join(target, 'profiles', profileId, 'history.json')));
    assert.ok(fs.existsSync(path.join(target, 'profiles', profileId, 'bookmarks.json')));
    assert.ok(fs.existsSync(path.join(target, 'shared-passwords.json')));
    assert.equal(
      fs.readFileSync(path.join(target, 'Partitions', 'profile-test', 'Cookies'), 'utf8'),
      'cookie-data',
    );

    const profile = readJson(path.join(target, 'profiles', profileId, 'profile.json'));
    assert.equal(
      profile.extensions[0].sourcePath,
      path.join(target, 'extensions', 'local'),
    );
    const appData = readJson(path.join(target, 'app.json'));
    assert.equal(
      appData.sharedExtensions[0].sourcePath,
      path.join(target, 'extensions', 'shared'),
    );
    const downloads = readJson(path.join(target, 'profiles', profileId, 'downloads.json'));
    assert.equal(downloads.items[0].savePath, externalDownload);

    const finalConfig = readJson(configPath);
    assert.equal(finalConfig.dataDir, target);
    assert.equal(finalConfig.pending, null);
    assert.equal(fs.existsSync(path.join(target, '.cerberus-migration.json')), false);

    const second = location.migratePendingDataLocation({
      dataDir: target,
      config: location.readLocationConfig(configPath),
      configPath,
    });
    assert.equal(second, null);
  } finally {
    if (previousConfigDir === undefined) {
      delete process.env.CERBERUS_CONFIG_DIR;
    } else {
      process.env.CERBERUS_CONFIG_DIR = previousConfigDir;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('migration обновляет path-derived ID расширений и переносит их chrome.storage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-location-unpacked-id-'));
  try {
    const source = path.join(root, 'old-data');
    const target = path.join(root, 'new-data');
    const configPath = path.join(root, 'config', 'data-location.json');
    const profileId = '22222222-2222-4222-8222-222222222222';
    const oldExtension = path.join(source, 'extensions', 'local-unpacked');
    const newExtension = path.join(target, 'extensions', 'local-unpacked');
    const keyedExtension = path.join(source, 'extensions', 'keyed');
    const oldId = extensionIdForPath(oldExtension);
    const newId = extensionIdForPath(newExtension);

    assert.notEqual(oldId, newId);
    fs.mkdirSync(oldExtension, { recursive: true });
    fs.writeFileSync(
      path.join(oldExtension, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'Unpacked', version: '1.0.0' }),
      'utf8',
    );
    fs.mkdirSync(keyedExtension, { recursive: true });
    fs.writeFileSync(
      path.join(keyedExtension, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'Keyed',
        version: '1.0.0',
        key: 'test-key',
      }),
      'utf8',
    );
    writeJson(path.join(source, 'profiles', profileId, 'profile.json'), {
      id: profileId,
      name: 'Перенос',
      extensions: [
        {
          id: oldId,
          name: 'Unpacked',
          sourcePath: oldExtension,
          enabled: true,
        },
        {
          id: 'c'.repeat(32),
          name: 'Keyed',
          sourcePath: keyedExtension,
          enabled: true,
        },
      ],
      pinnedExtensions: [oldId, 'c'.repeat(32)],
    });
    const oldStorage = path.join(
      source,
      'Partitions',
      `profile-${profileId}`,
      'Local Extension Settings',
      oldId,
    );
    const oldSyncStorage = path.join(
      source,
      'Partitions',
      `profile-${profileId}`,
      'Sync Extension Settings',
      oldId,
    );
    fs.mkdirSync(oldStorage, { recursive: true });
    fs.mkdirSync(oldSyncStorage, { recursive: true });
    fs.writeFileSync(path.join(oldStorage, 'value.ldb'), 'local-value', 'utf8');
    fs.writeFileSync(path.join(oldSyncStorage, 'value.ldb'), 'sync-value', 'utf8');

    location.prepareDataLocationChange({
      targetDir: target,
      dataDir: source,
      configPath,
    });
    const result = location.migratePendingDataLocation({
      dataDir: source,
      config: location.readLocationConfig(configPath),
      configPath,
    });
    assert.deepEqual(result.warnings, []);

    const moved = readJson(path.join(target, 'profiles', profileId, 'profile.json'));
    const unpacked = moved.extensions.find((item) => item.name === 'Unpacked');
    assert.equal(unpacked.id, newId);
    assert.equal(unpacked.sourcePath, newExtension);
    assert.equal(
      moved.extensions.find((item) => item.name === 'Keyed').id,
      'c'.repeat(32),
      'подписанный идентификатор не меняется',
    );
    assert.deepEqual(moved.pinnedExtensions, [newId, 'c'.repeat(32)]);

    const newStorage = path.join(
      target,
      'Partitions',
      `profile-${profileId}`,
      'Local Extension Settings',
      newId,
    );
    const newSyncStorage = path.join(
      target,
      'Partitions',
      `profile-${profileId}`,
      'Sync Extension Settings',
      newId,
    );
    assert.equal(fs.readFileSync(path.join(newStorage, 'value.ldb'), 'utf8'), 'local-value');
    assert.equal(fs.readFileSync(path.join(newSyncStorage, 'value.ldb'), 'utf8'), 'sync-value');
    assert.equal(
      fs.existsSync(
        path.join(
          target,
          'Partitions',
          `profile-${profileId}`,
          'Local Extension Settings',
          oldId,
        ),
      ),
      false,
    );

    const original = readJson(path.join(source, 'profiles', profileId, 'profile.json'));
    assert.equal(original.extensions[0].id, oldId, 'исходная папка не изменяется');
    assert.equal(fs.existsSync(path.join(oldStorage, 'value.ldb')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('migration использует имя папки профиля и не выходит за пределы staging', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-location-bad-profile-'));
  try {
    const source = path.join(root, 'old-data');
    const target = path.join(root, 'new-data');
    const configPath = path.join(root, 'config', 'data-location.json');
    const profileId = '33333333-3333-4333-8333-333333333333';
    const oldExtension = path.join(source, 'extensions', 'local-unpacked');
    const newExtension = path.join(target, 'extensions', 'local-unpacked');
    const oldId = extensionIdForPath(oldExtension);
    const newId = extensionIdForPath(newExtension);

    fs.mkdirSync(oldExtension, { recursive: true });
    fs.writeFileSync(
      path.join(oldExtension, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'Unpacked', version: '1.0.0' }),
      'utf8',
    );
    writeJson(path.join(source, 'profiles', profileId, 'profile.json'), {
      id: ['..', '..', '..', 'decoy'].join(path.sep),
      name: 'Повреждённый',
      extensions: [
        {
          id: oldId,
          name: 'Unpacked',
          sourcePath: oldExtension,
          enabled: true,
        },
      ],
    });

    const oldStorage = path.join(
      source,
      'Partitions',
      `profile-${profileId}`,
      'Local Extension Settings',
      oldId,
    );
    fs.mkdirSync(oldStorage, { recursive: true });
    fs.writeFileSync(path.join(oldStorage, 'value.ldb'), 'local-value', 'utf8');

    const decoyStorage = path.join(root, 'decoy', 'Local Extension Settings', oldId);
    fs.mkdirSync(decoyStorage, { recursive: true });
    fs.writeFileSync(path.join(decoyStorage, 'value.ldb'), 'decoy-value', 'utf8');

    location.prepareDataLocationChange({
      targetDir: target,
      dataDir: source,
      configPath,
    });
    const result = location.migratePendingDataLocation({
      dataDir: source,
      config: location.readLocationConfig(configPath),
      configPath,
    });
    assert.deepEqual(result.warnings, []);

    const newStorage = path.join(
      target,
      'Partitions',
      `profile-${profileId}`,
      'Local Extension Settings',
      newId,
    );
    assert.equal(fs.readFileSync(path.join(newStorage, 'value.ldb'), 'utf8'), 'local-value');
    assert.equal(
      fs.readFileSync(path.join(decoyStorage, 'value.ldb'), 'utf8'),
      'decoy-value',
      'повреждённый profile.id не должен направлять перенос за пределы staging',
    );
    assert.equal(
      fs.existsSync(path.join(root, 'decoy', 'Local Extension Settings', newId)),
      false,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('migration не создаёт .corrupt-копию повреждённого манифеста в исходной папке', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-location-manifest-'));
  try {
    const source = path.join(root, 'old-data');
    const target = path.join(root, 'new-data');
    const configPath = path.join(root, 'config', 'data-location.json');
    const profileId = '44444444-4444-4444-8444-444444444444';
    const extensionDir = path.join(source, 'extensions', 'broken');
    fs.mkdirSync(extensionDir, { recursive: true });
    fs.writeFileSync(path.join(extensionDir, 'manifest.json'), '{ broken', 'utf8');
    writeJson(path.join(source, 'profiles', profileId, 'profile.json'), {
      id: profileId,
      name: 'Повреждённый манифест',
      extensions: [
        {
          id: extensionIdForPath(extensionDir),
          name: 'Broken',
          sourcePath: extensionDir,
          enabled: true,
        },
      ],
    });

    location.prepareDataLocationChange({
      targetDir: target,
      dataDir: source,
      configPath,
    });
    location.migratePendingDataLocation({
      dataDir: source,
      config: location.readLocationConfig(configPath),
      configPath,
    });

    const leftovers = fs
      .readdirSync(extensionDir)
      .filter((name) => name.startsWith('manifest.json.corrupt-'));
    assert.deepEqual(leftovers, []);
    assert.equal(fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'), '{ broken');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('migration не перезаписывает непустую папку и отменяет подготовку', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-location-nonempty-'));
  try {
    const source = path.join(root, 'source');
    const target = path.join(root, 'target');
    const configPath = path.join(root, 'config', 'data-location.json');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, 'app.json'), '{"schemaVersion":1}', 'utf8');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'keep.txt'), 'keep', 'utf8');
    assert.throws(
      () =>
        location.prepareDataLocationChange({
          targetDir: target,
          dataDir: source,
          configPath,
        }),
      /не пуста/i,
    );
    assert.equal(fs.existsSync(configPath), false);
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'keep');

    const emptyTarget = path.join(root, 'empty-target');
    fs.mkdirSync(emptyTarget, { recursive: true });
    location.prepareDataLocationChange({
      targetDir: emptyTarget,
      dataDir: source,
      configPath,
    });
    assert.ok(readJson(configPath).pending);
    assert.equal(
      location.cancelPendingDataLocationChange({ dataDir: source, configPath }),
      true,
    );
    const config = readJson(configPath);
    assert.equal(config.dataDir, source);
    assert.equal(config.pending, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
