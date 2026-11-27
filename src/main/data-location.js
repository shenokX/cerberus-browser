'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readJson, writeJson } = require('./atomic');
const { extensionIdForPath } = require('./extension-id');

const CONFIG_SCHEMA_VERSION = 1;
const CONFIG_DIR_NAME = 'Cerberus';
const CONFIG_FILE_NAME = 'data-location.json';
const DATA_DIR_NAME = 'Cerberus';
const PORTABLE_DATA_DIR_NAME = 'CerberusData';
const MARKER_FILE_NAME = '.cerberus-migration.json';
const MIGRATION_PREFIX = '.cerberus-migrating-';
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;
const PROFILE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTENSION_STORAGE_DIRS = ['Local Extension Settings', 'Sync Extension Settings'];

function localAppDataDir() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

function roamingAppDataDir() {
  return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
}

function configRootDir() {
  const override = process.env.CERBERUS_CONFIG_DIR;
  if (override) {
    return path.resolve(override);
  }
  return path.join(roamingAppDataDir(), CONFIG_DIR_NAME);
}

function locationConfigPath() {
  return path.join(configRootDir(), CONFIG_FILE_NAME);
}

function dataDirOverride() {
  return process.env.CERBERUS_DATA_DIR || process.env.KEDR_DATA_DIR || '';
}

function portableDataDir() {
  const dir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (!dir) {
    return '';
  }
  return path.join(dir, PORTABLE_DATA_DIR_NAME);
}

function defaultDataDir() {
  return path.join(localAppDataDir(), DATA_DIR_NAME);
}

function samePath(left, right) {
  const normalize = (value) => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(left) === normalize(right);
}

function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function normalizePending(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const from = typeof raw.from === 'string' ? raw.from.trim() : '';
  const to = typeof raw.to === 'string' ? raw.to.trim() : '';
  if (!path.isAbsolute(from) || !path.isAbsolute(to)) {
    return null;
  }
  return {
    from: path.resolve(from),
    to: path.resolve(to),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
  };
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const dataDir = typeof raw.dataDir === 'string' ? raw.dataDir.trim() : '';
  if (!dataDir || !path.isAbsolute(dataDir)) {
    return null;
  }
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    dataDir: path.resolve(dataDir),
    pending: normalizePending(raw.pending),
  };
}

function readLocationConfig(filePath = locationConfigPath()) {
  return normalizeConfig(readJson(filePath, null));
}

function writeLocationConfig(config, filePath = locationConfigPath()) {
  const value = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    dataDir: path.resolve(config.dataDir),
    pending: normalizePending(config.pending),
  };
  writeJson(filePath, value);
  return value;
}

function resolveDataLocation() {
  const configPath = locationConfigPath();
  const override = dataDirOverride();
  if (override) {
    return {
      dataDir: path.resolve(override),
      source: 'override',
      configurable: false,
      configPath: null,
      pending: null,
    };
  }
  const portable = portableDataDir();
  if (portable) {
    return {
      dataDir: path.resolve(portable),
      source: 'portable',
      configurable: false,
      configPath: null,
      pending: null,
    };
  }
  const config = readLocationConfig(configPath);
  if (config) {
    return {
      dataDir: config.dataDir,
      source: 'config',
      configurable: true,
      configPath,
      pending: config.pending,
    };
  }
  return {
    dataDir: defaultDataDir(),
    source: 'default',
    configurable: true,
    configPath,
    pending: null,
  };
}

function realPathLoose(target) {
  const absolute = path.resolve(target);
  let existing = absolute;
  const rest = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) {
      break;
    }
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  let real = existing;
  try {
    real = fs.realpathSync.native ? fs.realpathSync.native(existing) : fs.realpathSync(existing);
  } catch {
    real = existing;
  }
  return rest.length > 0 ? path.join(real, ...rest) : real;
}

function validateDataLocationTarget(sourceDir, targetDir, configPath = null) {
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    throw new Error('Выберите папку для данных Cerberus');
  }
  const rawTarget = targetDir.trim();
  if (!path.isAbsolute(rawTarget)) {
    throw new Error('Путь к папке данных должен быть абсолютным');
  }
  const source = path.resolve(sourceDir);
  const target = path.resolve(rawTarget);
  if (samePath(source, target)) {
    throw new Error('Выбранная папка уже используется для данных Cerberus');
  }
  if (isInside(source, target)) {
    throw new Error('Новая папка не должна находиться внутри текущей папки данных');
  }
  if (isInside(target, source)) {
    throw new Error('Нельзя выбрать родительскую папку текущей папки данных');
  }
  if (samePath(realPathLoose(source), realPathLoose(target))) {
    throw new Error('Выбранная папка совпадает с текущей папкой данных');
  }
  const physicalSource = realPathLoose(source);
  const physicalTarget = realPathLoose(target);
  if (isInside(physicalSource, physicalTarget)) {
    throw new Error('Новая папка не должна находиться внутри текущей папки данных');
  }
  if (isInside(physicalTarget, physicalSource)) {
    throw new Error('Нельзя выбрать родительскую папку текущей папки данных');
  }
  if (configPath) {
    const resolvedConfig = path.resolve(configPath);
    if (samePath(target, resolvedConfig) || isInside(target, resolvedConfig)) {
      throw new Error(
        'Нельзя выбрать папку, в которой Cerberus хранит настройку расположения данных. Выберите другую папку',
      );
    }
  }

  let stats = null;
  try {
    stats = fs.lstatSync(target);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  if (stats) {
    if (stats.isSymbolicLink()) {
      throw new Error('Новая папка не должна быть символической ссылкой или junction');
    }
    if (!stats.isDirectory()) {
      throw new Error('Выбранный путь не является папкой');
    }
    const entries = fs.readdirSync(target);
    if (entries.length > 0) {
      throw new Error('Новая папка не пуста. Выберите пустую папку, чтобы не перезаписать данные');
    }
  }
  return {
    sourceDir: source,
    targetDir: target,
    exists: Boolean(stats),
    empty: true,
  };
}

function prepareDataLocationChange({ targetDir, dataDir, configPath = locationConfigPath() }) {
  const source = path.resolve(dataDir);
  const validation = validateDataLocationTarget(source, targetDir, configPath);
  writeLocationConfig(
    {
      dataDir: source,
      pending: {
        from: source,
        to: validation.targetDir,
        createdAt: new Date().toISOString(),
      },
    },
    configPath,
  );
  return {
    current: source,
    target: validation.targetDir,
    configPath,
  };
}

function cancelPendingDataLocationChange({ dataDir, configPath = locationConfigPath() }) {
  const config = readLocationConfig(configPath);
  if (!config || !config.pending) {
    return false;
  }
  writeLocationConfig(
    {
      dataDir: config.dataDir || path.resolve(dataDir),
      pending: null,
    },
    configPath,
  );
  return true;
}

function copyTree(sourceDir, targetDir, stats) {
  const sourceStats = fs.lstatSync(sourceDir);
  if (sourceStats.isSymbolicLink()) {
    throw new Error(`Символические ссылки и junction не поддерживаются при переносе: ${sourceDir}`);
  }
  if (!sourceStats.isDirectory()) {
    throw new Error(`Источник данных не является папкой: ${sourceDir}`);
  }
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (entry.name === MARKER_FILE_NAME) {
      continue;
    }
    const from = path.join(sourceDir, entry.name);
    const to = path.join(targetDir, entry.name);
    const itemStats = fs.lstatSync(from);
    if (itemStats.isSymbolicLink()) {
      throw new Error(`Символические ссылки и junction не поддерживаются при переносе: ${from}`);
    }
    if (itemStats.isDirectory()) {
      copyTree(from, to, stats);
    } else if (itemStats.isFile()) {
      fs.copyFileSync(from, to);
      stats.files += 1;
      stats.bytes += itemStats.size;
    } else {
      throw new Error(`Неподдерживаемый элемент в папке данных: ${from}`);
    }
  }
}

function rebaseManagedPath(value, oldDataDir, newDataDir) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) {
    return value;
  }
  const resolved = path.resolve(value);
  if (!samePath(resolved, oldDataDir) && !isInside(oldDataDir, resolved)) {
    return value;
  }
  const relative = path.relative(path.resolve(oldDataDir), resolved);
  return relative ? path.join(newDataDir, relative) : newDataDir;
}

function configuredDataDirMissing(location) {
  return Boolean(
    location &&
      location.configurable &&
      location.source === 'config' &&
      !fs.existsSync(location.dataDir),
  );
}

function readManifestQuiet(extensionDir) {
  try {
    const raw = fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(raw);
    return manifest && typeof manifest === 'object' ? manifest : null;
  } catch {
    return null;
  }
}

function migratedExtensionId(extension, oldDataDir, newDataDir) {
  if (
    !extension ||
    typeof extension !== 'object' ||
    typeof extension.id !== 'string' ||
    !EXTENSION_ID_PATTERN.test(extension.id) ||
    typeof extension.sourcePath !== 'string' ||
    !path.isAbsolute(extension.sourcePath)
  ) {
    return null;
  }
  const oldSource = path.resolve(extension.sourcePath);
  if (!isInside(path.join(oldDataDir, 'extensions'), oldSource)) {
    return null;
  }
  if (extensionIdForPath(oldSource) !== extension.id) {
    return null;
  }
  const newSource = rebaseManagedPath(oldSource, oldDataDir, newDataDir);
  if (newSource === extension.sourcePath) {
    return null;
  }
  if (!isInside(path.join(newDataDir, 'extensions'), newSource)) {
    return null;
  }
  const manifest = readManifestQuiet(oldSource);
  if (!manifest || manifest.key) {
    return null;
  }
  const newId = extensionIdForPath(newSource);
  return newId === extension.id ? null : { oldId: extension.id, newId };
}

function moveExtensionStorage(dataDir, profileId, remaps, warnings) {
  if (
    !remaps ||
    remaps.size === 0 ||
    typeof profileId !== 'string' ||
    !PROFILE_ID_PATTERN.test(profileId)
  ) {
    return;
  }
  const partitionsDir = path.join(dataDir, 'Partitions');
  const partitionDir = path.join(partitionsDir, `profile-${profileId}`);
  if (!isInside(partitionsDir, partitionDir)) {
    return;
  }
  for (const area of EXTENSION_STORAGE_DIRS) {
    const areaDir = path.join(partitionDir, area);
    for (const [oldId, newId] of remaps) {
      if (!EXTENSION_ID_PATTERN.test(oldId) || !EXTENSION_ID_PATTERN.test(newId)) {
        continue;
      }
      const from = path.join(areaDir, oldId);
      const to = path.join(areaDir, newId);
      if (!isInside(areaDir, from) || !isInside(areaDir, to)) {
        continue;
      }
      let stats = null;
      try {
        stats = fs.lstatSync(from);
      } catch {
        continue;
      }
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        continue;
      }
      if (fs.existsSync(to)) {
        warnings.push(
          `Данные расширения ${oldId} не перенесены в ${newId}: в ${area} уже есть папка нового идентификатора`,
        );
        continue;
      }
      try {
        fs.renameSync(from, to);
      } catch (error) {
        warnings.push(
          `Данные расширения ${oldId} не перенесены в ${newId}: ${error.message}`,
        );
      }
    }
  }
}

function remapExtensionList(extensions, oldDataDir, newDataDir, warnings) {
  const remaps = new Map();
  const remapByRecord = new Map();
  for (const extension of extensions) {
    if (!extension || typeof extension !== 'object') {
      continue;
    }
    const remap = migratedExtensionId(extension, oldDataDir, newDataDir);
    if (remap) {
      remapByRecord.set(extension, remap);
    }
  }
  for (const [extension, remap] of remapByRecord) {
    const conflict = extensions.some(
      (other) => other !== extension && other && other.id === remap.newId,
    );
    if (conflict) {
      warnings.push(
        `Идентификатор расширения ${remap.oldId} не обновлён: ${remap.newId} уже используется`,
      );
      continue;
    }
    extension.id = remap.newId;
    remaps.set(remap.oldId, remap.newId);
  }
  return remaps;
}

function rebaseExtensionPaths(dataDir, oldDataDir, newDataDir = dataDir, warnings = []) {
  const appFile = path.join(dataDir, 'app.json');
  const appData = readJson(appFile, null);
  if (appData && Array.isArray(appData.sharedExtensions)) {
    const remaps = remapExtensionList(appData.sharedExtensions, oldDataDir, newDataDir, warnings);
    let changed = remaps.size > 0;
    for (const extension of appData.sharedExtensions) {
      if (!extension || typeof extension !== 'object') {
        continue;
      }
      const next = rebaseManagedPath(extension.sourcePath, oldDataDir, newDataDir);
      if (next !== extension.sourcePath) {
        extension.sourcePath = next;
        changed = true;
      }
    }
    if (changed) {
      writeJson(appFile, appData);
    }
  }

  const profilesDir = path.join(dataDir, 'profiles');
  let entries = [];
  try {
    entries = fs.readdirSync(profilesDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const profileFile = path.join(profilesDir, entry.name, 'profile.json');
    const profile = readJson(profileFile, null);
    if (!profile || !Array.isArray(profile.extensions)) {
      continue;
    }
    const remaps = remapExtensionList(profile.extensions, oldDataDir, newDataDir, warnings);
    let changed = remaps.size > 0;
    for (const extension of profile.extensions) {
      if (!extension || typeof extension !== 'object') {
        continue;
      }
      const next = rebaseManagedPath(extension.sourcePath, oldDataDir, newDataDir);
      if (next !== extension.sourcePath) {
        extension.sourcePath = next;
        changed = true;
      }
    }
    if (Array.isArray(profile.pinnedExtensions) && remaps.size > 0) {
      const seen = new Set();
      const pinned = [];
      let pinnedChanged = false;
      for (const id of profile.pinnedExtensions) {
        const next = typeof id === 'string' && remaps.has(id) ? remaps.get(id) : id;
        if (next !== id) {
          pinnedChanged = true;
        }
        if (typeof next === 'string') {
          if (seen.has(next)) {
            pinnedChanged = true;
            continue;
          }
          seen.add(next);
        }
        pinned.push(next);
      }
      if (pinnedChanged) {
        profile.pinnedExtensions = pinned;
        changed = true;
      }
    }
    if (changed) {
      writeJson(profileFile, profile);
    }
    moveExtensionStorage(dataDir, entry.name, remaps, warnings);
  }
}

function countProfiles(dataDir) {
  try {
    return fs
      .readdirSync(path.join(dataDir, 'profiles'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).length;
  } catch {
    return 0;
  }
}

function markerPath(dataDir) {
  return path.join(dataDir, MARKER_FILE_NAME);
}

function writeMarker(dataDir, sourceDir) {
  fs.writeFileSync(
    markerPath(dataDir),
    `${JSON.stringify(
      {
        schemaVersion: CONFIG_SCHEMA_VERSION,
        sourceDir: path.resolve(sourceDir),
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

function markerMatches(dataDir, sourceDir) {
  const marker = readJson(markerPath(dataDir), null);
  return Boolean(
    marker &&
      typeof marker.sourceDir === 'string' &&
      samePath(marker.sourceDir, sourceDir),
  );
}

function removeMarker(dataDir) {
  try {
    fs.rmSync(markerPath(dataDir), { force: true });
  } catch {
    // Маркер не мешает работе приложения и будет удалён при следующем запуске.
  }
}

function removeEmptyTarget(targetDir, sourceDir) {
  if (!fs.existsSync(targetDir)) {
    return;
  }
  const stats = fs.lstatSync(targetDir);
  if (stats.isSymbolicLink()) {
    throw new Error('Новая папка не должна быть символической ссылкой или junction');
  }
  if (!stats.isDirectory()) {
    throw new Error('Выбранный путь не является папкой');
  }
  const entries = fs.readdirSync(targetDir);
  if (entries.length > 0) {
    throw new Error('Новая папка не пуста. Выберите пустую папку, чтобы не перезаписать данные');
  }
  fs.rmdirSync(targetDir);
}

function cleanupStaleStaging(parentDir, prefix, maxAgeMs = 12 * 60 * 60 * 1000) {
  let entries = [];
  try {
    entries = fs.readdirSync(parentDir, { withFileTypes: true });
  } catch {
    return;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) {
      continue;
    }
    const fullPath = path.join(parentDir, entry.name);
    try {
      const stats = fs.lstatSync(fullPath);
      if (stats.isSymbolicLink() || now - stats.mtimeMs < maxAgeMs) {
        continue;
      }
      fs.rmSync(fullPath, { recursive: true, force: true });
    } catch {
      // Незавершённую копию можно удалить вручную, она не мешает запуску.
    }
  }
}

function migrateDataDirectory({ sourceDir, targetDir, configPath = locationConfigPath() }) {
  const source = path.resolve(sourceDir);
  const target = path.resolve(targetDir);
  validateDataLocationTarget(source, target);

  const parent = path.dirname(target);
  const targetTag = path.basename(target).replace(/[^a-z0-9_.-]/gi, '_');
  const stagingPrefix = `${MIGRATION_PREFIX}${targetTag}-`;
  fs.mkdirSync(parent, { recursive: true });
  cleanupStaleStaging(parent, stagingPrefix);
  const staging = path.join(
    parent,
    `${stagingPrefix}${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  const stats = { files: 0, bytes: 0, profiles: 0, warnings: [] };
  try {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    copyTree(source, staging, stats);
    rebaseExtensionPaths(staging, source, target, stats.warnings);
    writeMarker(staging, source);
    removeEmptyTarget(target, source);
    fs.renameSync(staging, target);
  } catch (error) {
    try {
      fs.rmSync(staging, { recursive: true, force: true });
    } catch {
      // Временную папку можно удалить вручную.
    }
    throw error;
  }

  stats.profiles = countProfiles(target);
  let configError = null;
  try {
    writeLocationConfig({ dataDir: target, pending: null }, configPath);
  } catch (error) {
    configError = error.message;
  }
  if (!configError) {
    removeMarker(target);
  }
  return {
    migrated: true,
    from: source,
    to: target,
    dataDir: target,
    files: stats.files,
    bytes: stats.bytes,
    profiles: stats.profiles,
    warnings: stats.warnings,
    configError,
  };
}

function migratePendingDataLocation({
  dataDir,
  config,
  configPath = locationConfigPath(),
}) {
  const currentConfig = config || readLocationConfig(configPath);
  const pending = currentConfig && currentConfig.pending;
  if (!pending) {
    return null;
  }
  const source = path.resolve(pending.from || dataDir);
  const target = path.resolve(pending.to);

  if (!fs.existsSync(source)) {
    throw new Error(`Исходная папка данных не найдена: ${source}`);
  }

  let targetStats = null;
  try {
    targetStats = fs.lstatSync(target);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  if (targetStats) {
    if (targetStats.isSymbolicLink()) {
      throw new Error('Новая папка не должна быть символической ссылкой или junction');
    }
    if (!targetStats.isDirectory()) {
      throw new Error('Выбранный путь не является папкой');
    }
    if (fs.readdirSync(target).length > 0) {
      if (markerMatches(target, source)) {
        writeLocationConfig({ dataDir: target, pending: null }, configPath);
        removeMarker(target);
        return {
          migrated: true,
          recovered: true,
          from: source,
          to: target,
          dataDir: target,
          files: 0,
          bytes: 0,
          profiles: countProfiles(target),
          warnings: [],
          configError: null,
        };
      }
      throw new Error('Новая папка не пуста. Выберите пустую папку, чтобы не перезаписать данные');
    }
  }

  return migrateDataDirectory({ sourceDir: source, targetDir: target, configPath });
}

module.exports = {
  cancelPendingDataLocationChange,
  configRootDir,
  configuredDataDirMissing,
  dataDirOverride,
  defaultDataDir,
  isInside,
  localAppDataDir,
  locationConfigPath,
  migrateDataDirectory,
  migratePendingDataLocation,
  portableDataDir,
  prepareDataLocationChange,
  readLocationConfig,
  rebaseManagedPath,
  resolveDataLocation,
  samePath,
  validateDataLocationTarget,
  writeLocationConfig,
};
