'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {
  dataDirOverride,
  localAppDataDir,
  portableDataDir,
  resolveDataLocation,
} = require('./data-location');

const LEGACY_DATA_DIR_NAME = 'KedrBrowser';

function resolveDataDir() {
  return resolveDataLocation().dataDir;
}

const MIGRATED_PROFILE_FILES = [
  'profile.json',
  'history.json',
  'bookmarks.json',
  'downloads.json',
];

function migrateLegacyDataDir(dataDir) {
  if (dataDirOverride() || process.env.PORTABLE_EXECUTABLE_DIR || fs.existsSync(dataDir)) {
    return null;
  }
  const legacy = path.join(localAppDataDir(), LEGACY_DATA_DIR_NAME);
  if (!fs.existsSync(legacy)) {
    return null;
  }
  const staging = `${dataDir}.migrating`;
  const result = { profiles: 0, bookmarks: 0, history: 0 };
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(path.join(staging, 'profiles'), { recursive: true });
  try {
    const appFile = path.join(legacy, 'app.json');
    if (fs.existsSync(appFile)) {
      fs.copyFileSync(appFile, path.join(staging, 'app.json'));
    }
    const legacyProfiles = path.join(legacy, 'profiles');
    if (fs.existsSync(legacyProfiles)) {
      for (const entry of fs.readdirSync(legacyProfiles, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
          continue;
        }
        const source = path.join(legacyProfiles, entry.name);
        const target = path.join(staging, 'profiles', entry.name);
        fs.mkdirSync(target, { recursive: true });
        let copied = false;
        for (const name of MIGRATED_PROFILE_FILES) {
          const file = path.join(source, name);
          if (!fs.existsSync(file)) {
            continue;
          }
          fs.copyFileSync(file, path.join(target, name));
          copied = true;
          if (name === 'bookmarks.json') {
            result.bookmarks += countItems(file);
          }
          if (name === 'history.json') {
            result.history += countItems(file);
          }
        }
        if (copied) {
          result.profiles += 1;
        }
      }
    }
    fs.renameSync(staging, dataDir);
    return result;
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function countItems(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(data.entries)) {
      return data.entries.length;
    }
    if (Array.isArray(data.items)) {
      return data.items.length;
    }
  } catch {
    // Повреждённый файл пропускаем, перенос остального продолжается.
  }
  return 0;
}

function ensureDataDirs(dataDir) {
  const dirs = [
    dataDir,
    path.join(dataDir, 'profiles'),
    path.join(dataDir, 'extensions'),
    path.join(dataDir, 'logs'),
    path.join(dataDir, 'recovery'),
    path.join(dataDir, 'Partitions'),
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function profileDir(dataDir, profileId) {
  return path.join(dataDir, 'profiles', profileId);
}

function profileFile(dataDir, profileId, name) {
  return path.join(profileDir(dataDir, profileId), name);
}

function partitionFor(profileId) {
  return `persist:profile-${profileId}`;
}

function assertProfileId(profileId) {
  if (typeof profileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(profileId)) {
    throw new Error('Некорректный идентификатор профиля');
  }
  return profileId;
}

module.exports = {
  assertProfileId,
  dataDirOverride,
  ensureDataDirs,
  localAppDataDir,
  migrateLegacyDataDir,
  partitionFor,
  portableDataDir,
  profileDir,
  profileFile,
  resolveDataDir,
  resolveDataLocation,
};
