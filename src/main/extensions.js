'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');

const { copyDirectory } = require('./atomic');
const { parseCrx3, extensionIdFromKey } = require('./crx');
const { extensionIdForPath } = require('./extension-id');
const {
  describeManifestAction,
  parseOfficialStoreId,
  readExtensionIcon,
  validateExtensionUrl,
} = require('./extension-actions');

const PERMISSION_LABELS = {
  activeTab: 'Доступ к активной вкладке',
  alarms: 'Таймеры и пробуждение',
  bookmarks: 'Закладки',
  clipboardRead: 'Чтение буфера обмена',
  clipboardWrite: 'Запись в буфер обмена',
  contentSettings: 'Настройки сайтов',
  contextMenus: 'Контекстное меню',
  cookies: 'Cookies',
  downloads: 'Загрузки',
  history: 'История',
  identity: 'Вход в аккаунт',
  idle: 'Состояние системы',
  management: 'Управление расширениями',
  notifications: 'Уведомления',
  offscreen: 'Фоновые страницы',
  privacy: 'Настройки приватности',
  scripting: 'Сценарии на страницах',
  sessions: 'Сессии браузера',
  storage: 'Локальное хранилище',
  tabs: 'Вкладки',
  topSites: 'Популярные сайты',
  unlimitedStorage: 'Неограниченное хранилище',
  webNavigation: 'Навигация по сайтам',
  webRequest: 'Сетевые запросы',
  webRequestBlocking: 'Блокировка сетевых запросов',
};

const ID_PATTERN = /^[a-p]{32}$/;

function normalizePinnedIds(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string' || !ID_PATTERN.test(item) || result.includes(item)) {
      continue;
    }
    result.push(item);
  }
  return result.slice(0, 40);
}

function idForManifest(manifest) {
  if (!manifest.key) {
    return null;
  }
  try {
    const id = extensionIdFromKey(Buffer.from(String(manifest.key), 'base64'));
    return ID_PATTERN.test(id) ? id : null;
  } catch {
    return null;
  }
}

function findManifestRoot(root) {
  const direct = path.join(root, 'manifest.json');
  if (fs.existsSync(direct)) {
    return root;
  }
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const directories = entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink());
  if (directories.length === 1) {
    return findManifestRoot(path.join(root, directories[0].name));
  }
  return null;
}

function readManifest(root) {
  const manifestRoot = findManifestRoot(root);
  if (!manifestRoot) {
    throw new Error('В выбранной папке нет manifest.json');
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(manifestRoot, 'manifest.json'), 'utf8'));
  } catch (error) {
    throw new Error(`Не удалось прочитать manifest.json: ${error.message}`);
  }
  if (!manifest.name || !manifest.version) {
    throw new Error('В manifest.json нет названия или версии расширения');
  }
  if (![2, 3].includes(Number(manifest.manifest_version))) {
    throw new Error('Поддерживаются расширения Manifest V2 и V3');
  }
  return { manifest, manifestRoot };
}

function permissionDetails(manifest) {
  const raw = [
    ...(Array.isArray(manifest.permissions) ? manifest.permissions : []),
    ...(Array.isArray(manifest.host_permissions) ? manifest.host_permissions : []),
    ...(Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : []),
    ...(Array.isArray(manifest.optional_host_permissions)
      ? manifest.optional_host_permissions
      : []),
  ].filter((item) => typeof item === 'string');
  const unique = [...new Set(raw)];
  const labels = unique.map((permission) => {
    if (PERMISSION_LABELS[permission]) {
      return PERMISSION_LABELS[permission];
    }
    if (permission === '<all_urls>') {
      return 'Доступ ко всем сайтам';
    }
    if (/^https?:\/\//.test(permission) || permission.includes('://')) {
      return `Доступ к сайтам: ${permission}`;
    }
    return permission;
  });
  return { raw: unique, labels: [...new Set(labels)] };
}

function validateZipEntries(zip) {
  const entries = zip.getEntries();
  if (entries.length > 20000) {
    throw new Error('В архиве слишком много файлов');
  }
  let total = 0;
  for (const entry of entries) {
    const name = entry.entryName.replace(/\\/g, '/');
    if (
      name.startsWith('/') ||
      name.includes('../') ||
      name === '..' ||
      /^[a-z]:/i.test(name)
    ) {
      throw new Error('Архив содержит недопустимые пути');
    }
    total += entry.header.size;
    if (total > 200 * 1024 * 1024) {
      throw new Error('Распакованный архив слишком большой');
    }
  }
  return entries;
}

function extractZipBuffer(buffer, destination) {
  const zip = new AdmZip(buffer);
  const entries = validateZipEntries(zip);
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of entries) {
    const name = entry.entryName.replace(/\\/g, '/');
    const target = path.resolve(destination, name);
    const root = path.resolve(destination);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new Error('Архив содержит недопустимые пути');
    }
    if (entry.isDirectory) {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
  }
}

function uniqueTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function retry(task, attempts = 5) {
  let lastError = null;
  for (let index = 0; index < attempts; index += 1) {
    try {
      return task();
    } catch (error) {
      lastError = error;
      if (!['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code)) {
        throw error;
      }
      const until = Date.now() + 80 * (index + 1);
      while (Date.now() < until) {
        // Короткая синхронная пауза нужна, чтобы Windows отпустила файлы.
      }
    }
  }
  throw lastError;
}

function replaceDirectory(sourceDir, targetDir) {
  const staging = `${targetDir}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const backup = `${targetDir}.old-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  copyDirectory(sourceDir, staging);
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  let moved = false;
  try {
    if (fs.existsSync(targetDir)) {
      retry(() => fs.renameSync(targetDir, backup));
      moved = true;
    }
    retry(() => fs.renameSync(staging, targetDir));
  } catch (error) {
    if (moved && !fs.existsSync(targetDir)) {
      try {
        fs.renameSync(backup, targetDir);
      } catch {
        // Старую версию можно восстановить вручную из резервной папки.
      }
    }
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  if (moved) {
    try {
      retry(() => fs.rmSync(backup, { recursive: true, force: true }));
    } catch {
      // Резервную папку удалим при следующей установке или очистке.
    }
  }
}

function extensionApi(session) {
  if (session.extensions) {
    return {
      load: (target, options) => session.extensions.loadExtension(target, options),
      remove: (id) => session.extensions.removeExtension(id),
      all: () => session.extensions.getAllExtensions(),
      get: (id) => session.extensions.getExtension(id),
    };
  }
  return {
    load: (target, options) => session.loadExtension(target, options),
    remove: (id) => session.removeExtension(id),
    all: () => session.getAllExtensions(),
    get: (id) => session.getExtension(id),
  };
}

async function loadExtensionReady(session, sourcePath, options, timeoutMs = 3000) {
  const loaded = await extensionApi(session).load(sourcePath, options);
  const background = loaded && loaded.manifest ? loaded.manifest.background : null;
  const workers = session.serviceWorkers;
  if (!background || !background.service_worker || !workers) {
    return loaded;
  }
  const scope = `chrome-extension://${loaded.id}/`;
  if (typeof workers.startWorkerForScope === 'function') {
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      workers.startWorkerForScope(scope).then(finish, finish);
    });
    return loaded;
  }
  if (typeof workers.on !== 'function') {
    return loaded;
  }
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      workers.removeListener('registration-completed', onScope);
      resolve();
    };
    const onScope = (_event, details) => {
      if (details && details.scope === scope) {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    workers.on('registration-completed', onScope);
  });
  return loaded;
}

class ExtensionManager {
  constructor({ dataDir, profileStore, appStore, getSession, onChange }) {
    this.dataDir = dataDir;
    this.profileStore = profileStore;
    this.appStore = appStore;
    this.getSession = getSession;
    this.onChange = onChange || (() => {});
    this.extensionsDir = path.join(dataDir, 'extensions');
    fs.mkdirSync(this.extensionsDir, { recursive: true });
    this.operation = Promise.resolve();
    this.uiCache = new Map();
  }

  serialize(task) {
    const next = this.operation.then(task, task);
    this.operation = next.catch(() => {});
    return next;
  }

  sharedList() {
    return this.appStore.settings.sharedExtensions.map((extension) => ({
      ...extension,
      profiles: this.profileStore.list().map((profile) => {
        const record = profile.extensions.find((item) => item.id === extension.id);
        return {
          id: profile.id,
          name: profile.name,
          color: profile.color,
          icon: profile.icon,
          status: !record ? 'missing' : record.enabled ? 'installed' : 'disabled',
          error: record?.error || null,
        };
      }),
    }));
  }

  profileList(profileId) {
    const profile = this.profileStore.get(profileId);
    const sharedIds = new Set(this.appStore.settings.sharedExtensions.map((item) => item.id));
    const pinned = new Set(normalizePinnedIds(profile.pinnedExtensions));
    return profile.extensions.map((extension) => {
      const ui = this.describeRecord(extension, pinned.has(extension.id));
      return {
        ...ui,
        fromShared: sharedIds.has(extension.id) || extension.fromShared === true,
      };
    });
  }

  descriptorFor(record) {
    if (!record || !record.id) {
      return {
        icon: null,
        action: {
          kind: 'none',
          canLaunch: false,
          reason: 'Не удалось определить расширение',
        },
      };
    }
    let stamp = '';
    try {
      stamp = String(fs.statSync(path.join(record.sourcePath, 'manifest.json')).mtimeMs);
    } catch {
      // Ниже будет понятная ошибка чтения.
    }
    const cacheKey = `${record.id}:${record.sourcePath}:${stamp}`;
    const cached = this.uiCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    let descriptor;
    try {
      if (!fs.existsSync(record.sourcePath)) {
        throw new Error('Файлы расширения не найдены');
      }
      const { manifest, manifestRoot } = readManifest(record.sourcePath);
      const action = describeManifestAction(manifest, record.id);
      descriptor = {
        icon: action.iconPath ? readExtensionIcon(manifestRoot, action.iconPath) : null,
        action,
      };
    } catch (error) {
      descriptor = {
        icon: null,
        action: {
          kind: 'none',
          canLaunch: false,
          reason: `Не удалось прочитать manifest.json: ${error.message}`,
        },
      };
    }
    this.uiCache.set(cacheKey, descriptor);
    return descriptor;
  }

  describeRecord(record, pinned = false) {
    const descriptor = this.descriptorFor(record);
    const source = descriptor.action || {};
    let reason = source.reason || null;
    if (!fs.existsSync(record.sourcePath)) {
      reason = 'Файлы расширения не найдены';
    } else if (!record.enabled) {
      reason = 'Расширение отключено в профиле';
    } else if (record.error) {
      reason = `Ошибка загрузки: ${record.error}`;
    }
    return {
      ...record,
      pinned,
      icon: descriptor.icon || null,
      action: {
        kind: source.kind || 'none',
        canLaunch: Boolean(source.canLaunch) && !reason,
        reason,
        notice: source.notice || null,
        hasPopup: Boolean(source.popupUrl),
        hasOptions: Boolean(source.optionsUrl),
      },
    };
  }

  pinnedList(profileId) {
    const profile = this.profileStore.get(profileId);
    const records = new Map(profile.extensions.map((item) => [item.id, item]));
    return normalizePinnedIds(profile.pinnedExtensions)
      .map((id) => records.get(id))
      .filter(Boolean)
      .map((record) => this.describeRecord(record, true));
  }

  launchInfo(profileId, extensionId) {
    const profile = this.profileStore.get(profileId);
    const record = profile.extensions.find((item) => item.id === extensionId);
    if (!record) {
      return { canLaunch: false, reason: 'Расширение удалено из профиля' };
    }
    const descriptor = this.descriptorFor(record);
    const source = descriptor.action || {};
    let reason = source.reason || null;
    if (!fs.existsSync(record.sourcePath)) {
      reason = 'Файлы расширения не найдены';
    } else if (!record.enabled) {
      reason = 'Расширение отключено в профиле';
    } else if (record.error) {
      reason = `Ошибка загрузки: ${record.error}`;
    }
    if (reason || !source.canLaunch) {
      return {
        canLaunch: false,
        reason: reason || 'Запуск расширения недоступен',
        record,
      };
    }
    if (source.kind === 'popup') {
      const popupUrl = validateExtensionUrl(source.popupUrl, extensionId);
      if (!popupUrl) {
        return {
          canLaunch: false,
          reason: 'Некорректный адрес popup расширения',
          record,
        };
      }
      return {
        canLaunch: true,
        kind: 'popup',
        popupUrl,
        notice: source.notice || null,
        record,
      };
    }
    if (source.kind === 'options') {
      const optionsUrl = validateExtensionUrl(source.optionsUrl, extensionId);
      if (!optionsUrl) {
        return {
          canLaunch: false,
          reason: 'Некорректный адрес страницы настроек расширения',
          record,
        };
      }
      return {
        canLaunch: true,
        kind: 'options',
        optionsUrl,
        notice: source.notice || null,
        record,
      };
    }
    return {
      canLaunch: false,
      reason: source.reason || 'Запуск расширения недоступен',
      record,
    };
  }

  async ensureLoaded(profileId, extensionId) {
    const session = this.getSession(profileId);
    const loaded = extensionApi(session).all().some((item) => item.id === extensionId);
    if (!loaded) {
      await this.loadRecord(profileId, extensionId);
    }
  }

  suggest(profileId, query) {
    const text = String(query || '').trim().toLocaleLowerCase('ru');
    const profile = this.profileStore.get(profileId);
    const pinned = new Set(normalizePinnedIds(profile.pinnedExtensions));
    const items = [];
    for (const record of profile.extensions) {
      const ui = this.describeRecord(record, pinned.has(record.id));
      if (!text && !ui.pinned) {
        continue;
      }
      const haystack = `${ui.name || ''} ${ui.id}`.toLocaleLowerCase('ru');
      if (text && !haystack.includes(text)) {
        continue;
      }
      items.push({
        type: 'extension',
        extensionId: ui.id,
        title: ui.name || 'Расширение',
        subtitle: ui.action.canLaunch
          ? ui.pinned
            ? 'Закреплённое расширение'
            : 'Расширение'
          : ui.action.reason || 'Запуск недоступен',
        icon: ui.icon,
        canLaunch: ui.action.canLaunch,
        pinned: ui.pinned,
      });
    }
    items.sort((left, right) => {
      if (left.pinned !== right.pinned) {
        return left.pinned ? -1 : 1;
      }
      if (left.canLaunch !== right.canLaunch) {
        return left.canLaunch ? -1 : 1;
      }
      return left.title.localeCompare(right.title, 'ru');
    });
    return items.slice(0, 5);
  }

  pin(profileId, extensionId) {
    const profile = this.profileStore.get(profileId);
    const record = profile.extensions.find((item) => item.id === extensionId);
    if (!record) {
      throw new Error('Расширение не установлено в профиле');
    }
    const pinned = normalizePinnedIds(profile.pinnedExtensions);
    if (!pinned.includes(extensionId)) {
      pinned.push(extensionId);
    }
    profile.pinnedExtensions = pinned.slice(0, 40);
    this.profileStore.update(profileId, { pinnedExtensions: profile.pinnedExtensions });
    this.onChange();
    return this.pinnedList(profileId);
  }

  unpin(profileId, extensionId) {
    const profile = this.profileStore.get(profileId);
    const pinned = normalizePinnedIds(profile.pinnedExtensions).filter(
      (item) => item !== extensionId,
    );
    this.profileStore.update(profileId, { pinnedExtensions: pinned });
    this.onChange();
    return this.pinnedList(profileId);
  }

  async ensureProfileExtensions(profileId) {
    const profile = this.profileStore.get(profileId);
    const session = this.getSession(profileId);
    const loaded = new Set(extensionApi(session).all().map((extension) => extension.id));
    let changed = false;
    for (const record of profile.extensions) {
      if (!record.enabled || loaded.has(record.id)) {
        continue;
      }
      try {
        if (!fs.existsSync(record.sourcePath)) {
          throw new Error('Файлы расширения не найдены');
        }
        const loadedExtension = await loadExtensionReady(
          session,
          record.sourcePath,
          { allowFileAccess: true },
        );
        if (!record.id) {
          record.id = loadedExtension.id;
        } else if (loadedExtension.id !== record.id) {
          throw new Error('Идентификатор расширения не совпал с сохранённым');
        }
        record.error = null;
        record.name = loadedExtension.name || record.name;
        record.version = loadedExtension.version || record.version;
        changed = true;
      } catch (error) {
        record.error = error.message;
        changed = true;
      }
    }
    if (changed) {
      this.profileStore.update(profileId, { extensions: profile.extensions });
      this.onChange();
    }
  }

  async attachToProfile(profileId, record) {
    return this.serialize(async () => {
      const profile = this.profileStore.get(profileId);
      const session = this.getSession(profileId);
      const api = extensionApi(session);
      let actualId = record.id;
      const already = actualId
        ? api.all().find((extension) => extension.id === actualId)
        : null;
      if (!already) {
        if (!fs.existsSync(record.sourcePath)) {
          throw new Error('Файлы расширения не найдены');
        }
        const loaded = await loadExtensionReady(session, record.sourcePath, {
          allowFileAccess: true,
        });
        if (actualId && loaded.id !== actualId) {
          try {
            api.remove(loaded.id);
          } catch {
            // Расширение могло не успеть загрузиться.
          }
          throw new Error('Идентификатор расширения не совпал с ожидаемым');
        }
        actualId = loaded.id;
      }
      const existing = profile.extensions.find((item) => item.id === actualId);
      if (existing) {
        Object.assign(existing, record, { id: actualId, enabled: true, error: null });
      } else {
        profile.extensions.push({
          ...record,
          id: actualId,
          enabled: true,
          error: null,
          installedAt: record.installedAt || new Date().toISOString(),
        });
      }
      this.profileStore.update(profileId, { extensions: profile.extensions });
      this.onChange();
      return this.profileList(profileId).find((item) => item.id === actualId);
    });
  }

  async installForProfile(profileId, sourcePath) {
    return this.serialize(async () => {
      const installed = await this.installSource(sourcePath);
      return this.attachResolved(profileId, installed);
    });
  }

  async attachResolved(profileId, installed) {
    const profile = this.profileStore.get(profileId);
    const session = this.getSession(profileId);
    const api = extensionApi(session);
    const loaded = await loadExtensionReady(session, installed.sourcePath, {
      allowFileAccess: true,
    });
    if (installed.id && loaded.id !== installed.id) {
      try {
        api.remove(loaded.id);
      } catch {
        // Расширение могло не успеть загрузиться.
      }
      throw new Error('Идентификатор расширения не совпал с ожидаемым');
    }
    installed.id = loaded.id;
    installed.name = loaded.name || installed.name;
    installed.version = loaded.version || installed.version;
    const existing = profile.extensions.find((item) => item.id === installed.id);
    if (existing) {
      Object.assign(existing, installed, { enabled: true, error: null });
    } else {
      profile.extensions.push({
        ...installed,
        enabled: true,
        error: null,
        installedAt: new Date().toISOString(),
      });
    }
    this.profileStore.update(profileId, { extensions: profile.extensions });
    this.adoptShared(installed);
    this.onChange();
    return this.profileList(profileId).find((item) => item.id === installed.id);
  }

  async installShared(sourcePath) {
    return this.serialize(async () => {
      const installed = await this.installSource(sourcePath);
      if (!installed.id) {
        throw new Error(
          'Для общего набора нужно расширение с ключом или файл CRX. Установите распакованное расширение в профиль и примените его ко всем.',
        );
      }
      this.upsertShared(installed);
      this.onChange();
      return installed;
    });
  }

  async installFromStore(storeInput, profileId) {
    const extensionId = parseStoreId(storeInput);
    const crx = await fetchStoreCrx(extensionId);
    const parsed = parseCrx3(crx, extensionId);
    const temp = uniqueTempDir('cerberus-crx-');
    try {
      extractZipBuffer(parsed.zipBuffer, temp);
      return await this.serialize(async () => {
        const installed = await this.installSource(temp, {
          expectedId: parsed.crxId,
          publicKey: parsed.publicKey,
        });
        if (profileId) {
          return this.attachResolved(profileId, installed);
        }
        this.upsertShared(installed);
        this.onChange();
        return installed;
      });
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  async installSource(sourcePath, options = {}) {
    const stats = fs.statSync(sourcePath);
    let workDir = sourcePath;
    let cleanup = null;
    let expectedId = options.expectedId || null;
    let publicKey = options.publicKey || null;

    if (stats.isFile()) {
      const extension = path.extname(sourcePath).toLowerCase();
      if (extension === '.zip') {
        workDir = uniqueTempDir('cerberus-zip-');
        cleanup = workDir;
        extractZipBuffer(fs.readFileSync(sourcePath), workDir);
      } else if (extension === '.crx') {
        const parsed = parseCrx3(fs.readFileSync(sourcePath), expectedId || undefined);
        expectedId = parsed.crxId;
        publicKey = parsed.publicKey;
        workDir = uniqueTempDir('cerberus-crx-');
        cleanup = workDir;
        extractZipBuffer(parsed.zipBuffer, workDir);
      } else {
        throw new Error('Выберите папку с расширением, файл .zip или .crx');
      }
    } else if (!stats.isDirectory()) {
      throw new Error('Выбранный путь не является папкой или файлом');
    }

    try {
      const { manifest, manifestRoot } = readManifest(workDir);
      const manifestId = idForManifest(manifest);
      if (manifestId && expectedId && manifestId !== expectedId) {
        throw new Error('Ключ расширения не совпадает с подписью CRX');
      }
      if (manifestId && publicKey) {
        const keyId = extensionIdFromKey(publicKey);
        if (keyId !== manifestId) {
          throw new Error('Ключ расширения не совпадает с подписью CRX');
        }
      }
      let targetName;
      if (options.targetDir) {
        targetName = null;
      } else if (manifestId) {
        targetName = manifestId;
      } else if (expectedId) {
        targetName = expectedId;
      } else {
        targetName = `local-${crypto
          .createHash('sha256')
          .update(path.resolve(sourcePath))
          .digest('hex')
          .slice(0, 16)}`;
      }
      const targetDir = options.targetDir
        ? path.resolve(options.targetDir)
        : path.join(this.extensionsDir, targetName);
      if (!targetDir.startsWith(path.resolve(this.extensionsDir))) {
        throw new Error('Недопустимый путь установки расширения');
      }
      const finalId = manifestId || expectedId || null;

      if (finalId) {
        await this.unloadFromAllProfiles(finalId);
      }
      await this.unloadBySourcePath(targetDir);

      const override = { ...manifest };
      if (publicKey && !override.key) {
        override.key = publicKey.toString('base64');
      }
      replaceDirectory(manifestRoot, targetDir);
      if (override.key !== manifest.key) {
        fs.writeFileSync(
          path.join(targetDir, 'manifest.json'),
          `${JSON.stringify(override, null, 2)}\n`,
          'utf8',
        );
      }

      const installedManifest = JSON.parse(
        fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf8'),
      );
      const permissions = permissionDetails(installedManifest);
      const record = {
        id: finalId,
        name: String(installedManifest.name || path.basename(targetDir)).slice(0, 120),
        version: String(installedManifest.version || '0'),
        description: String(installedManifest.description || '').slice(0, 500),
        manifestVersion: Number(installedManifest.manifest_version),
        sourcePath: targetDir,
        permissions: permissions.labels,
        permissionsRaw: permissions.raw,
        keyed: Boolean(installedManifest.key || expectedId),
        installedAt: new Date().toISOString(),
      };
      return record;
    } finally {
      if (cleanup) {
        fs.rmSync(cleanup, { recursive: true, force: true });
      }
    }
  }

  async loadRecord(profileId, extensionId) {
    const profile = this.profileStore.get(profileId);
    const record = profile.extensions.find((item) => item.id === extensionId);
    if (!record) {
      throw new Error('Расширение не установлено в профиле');
    }
    if (!fs.existsSync(record.sourcePath)) {
      record.error = 'Файлы расширения не найдены';
      this.profileStore.update(profileId, { extensions: profile.extensions });
      throw new Error(record.error);
    }
    const session = this.getSession(profileId);
    const api = extensionApi(session);
    const loadedExtension = await loadExtensionReady(session, record.sourcePath, {
      allowFileAccess: true,
    });
    if (loadedExtension.id !== record.id) {
      try {
        api.remove(loadedExtension.id);
      } catch {
        // Расширение могло не успеть загрузиться.
      }
      record.error = 'Идентификатор расширения не совпал с сохранённым';
      this.profileStore.update(profileId, { extensions: profile.extensions });
      throw new Error(record.error);
    }
    record.enabled = true;
    record.error = null;
    record.name = loadedExtension.name || record.name;
    record.version = loadedExtension.version || record.version;
    this.profileStore.update(profileId, { extensions: profile.extensions });
    return record;
  }

  async unloadFromAllProfiles(extensionId) {
    if (!extensionId) {
      return;
    }
    for (const profile of this.profileStore.list()) {
      const record = profile.extensions.find((item) => item.id === extensionId);
      if (!record) {
        continue;
      }
      try {
        const api = extensionApi(this.getSession(profile.id));
        if (api.all().some((item) => item.id === extensionId)) {
          api.remove(extensionId);
        }
      } catch {
        // Расширение могло быть уже выгружено.
      }
    }
  }

  async unloadBySourcePath(sourcePath) {
    const normalized = path.resolve(sourcePath).toLowerCase();
    for (const profile of this.profileStore.list()) {
      for (const record of profile.extensions) {
        if (path.resolve(record.sourcePath).toLowerCase() !== normalized) {
          continue;
        }
        try {
          const api = extensionApi(this.getSession(profile.id));
          if (api.all().some((item) => item.id === record.id)) {
            api.remove(record.id);
          }
        } catch {
          // Расширение могло быть уже выгружено.
        }
      }
    }
  }

  async toggle(profileId, extensionId, enabled) {
    return this.serialize(async () => {
      const profile = this.profileStore.get(profileId);
      const record = profile.extensions.find((item) => item.id === extensionId);
      if (!record) {
        throw new Error('Расширение не установлено в профиле');
      }
      if (enabled) {
        await this.loadRecord(profileId, extensionId);
      } else {
        const api = extensionApi(this.getSession(profileId));
        try {
          api.remove(extensionId);
        } catch {
          // Расширение могло быть уже выгружено.
        }
        record.enabled = false;
        record.error = null;
        this.profileStore.update(profileId, { extensions: profile.extensions });
      }
      this.onChange();
      return this.profileList(profileId).find((item) => item.id === extensionId);
    });
  }

  async removeFromProfile(profileId, extensionId) {
    return this.serialize(async () => {
      const profile = this.profileStore.get(profileId);
      const record = profile.extensions.find((item) => item.id === extensionId);
      if (!record) {
        return false;
      }
      try {
        extensionApi(this.getSession(profileId)).remove(extensionId);
      } catch {
        // Расширение могло быть уже выгружено.
      }
      profile.extensions = profile.extensions.filter((item) => item.id !== extensionId);
      this.profileStore.update(profileId, {
        extensions: profile.extensions,
        pinnedExtensions: normalizePinnedIds(profile.pinnedExtensions).filter(
          (item) => item !== extensionId,
        ),
      });
      this.onChange();
      return true;
    });
  }

  async retry(profileId, extensionId) {
    return this.serialize(async () => {
      const profile = this.profileStore.get(profileId);
      let record = profile.extensions.find((item) => item.id === extensionId);
      if (!record) {
        const shared = this.appStore.settings.sharedExtensions.find(
          (item) => item.id === extensionId,
        );
        if (!shared) {
          throw new Error('Расширение не найдено в общем наборе');
        }
        record = {
          ...shared,
          enabled: true,
          error: null,
          installedAt: new Date().toISOString(),
        };
        profile.extensions.push(record);
        this.profileStore.update(profileId, { extensions: profile.extensions });
      }
      await this.loadRecord(profileId, extensionId);
      this.onChange();
      return this.profileList(profileId).find((item) => item.id === extensionId);
    });
  }

  async applyShared(extensionId, profileIds) {
    return this.serialize(async () => {
      const shared = this.appStore.settings.sharedExtensions.find(
        (item) => item.id === extensionId,
      );
      if (!shared) {
        throw new Error('Расширение не найдено в общем наборе');
      }
      const results = [];
      for (const profileId of profileIds) {
        let profile;
        try {
          profile = this.profileStore.get(profileId);
        } catch (error) {
          results.push({ profileId, status: 'error', error: error.message });
          continue;
        }
        const existing = profile.extensions.find((item) => item.id === extensionId);
        if (existing) {
          results.push({
            profileId,
            profileName: profile.name,
            status: existing.enabled ? 'already' : 'disabled',
            error: existing.error || null,
          });
          continue;
        }
        const record = {
          ...shared,
          enabled: true,
          error: null,
          installedAt: new Date().toISOString(),
        };
        profile.extensions.push(record);
        this.profileStore.update(profileId, { extensions: profile.extensions });
        try {
          await this.loadRecord(profileId, extensionId);
          results.push({ profileId, profileName: profile.name, status: 'installed' });
        } catch (error) {
          results.push({
            profileId,
            profileName: profile.name,
            status: 'error',
            error: error.message,
          });
        }
      }
      this.onChange();
      return results;
    });
  }

  async updateShared(extensionId, sourcePath, options = {}) {
    return this.serialize(async () => {
      const shared = this.appStore.settings.sharedExtensions.find(
        (item) => item.id === extensionId,
      );
      if (!shared) {
        throw new Error('Расширение не найдено в общем наборе');
      }
      const installed = await this.installSource(sourcePath, {
        ...options,
        targetDir: shared.sourcePath,
      });
      if (installed.id && installed.id !== extensionId) {
        throw new Error('Обновлённое расширение имеет другой идентификатор');
      }
      installed.id = extensionId;
      this.upsertShared(installed);
      const results = [];
      for (const profile of this.profileStore.list()) {
        const record = profile.extensions.find((item) => item.id === extensionId);
        if (!record) {
          results.push({
            profileId: profile.id,
            profileName: profile.name,
            status: 'missing',
          });
          continue;
        }
        Object.assign(record, installed, { id: extensionId, enabled: record.enabled, error: null });
        this.profileStore.update(profile.id, { extensions: profile.extensions });
        if (!record.enabled) {
          results.push({
            profileId: profile.id,
            profileName: profile.name,
            status: 'disabled',
          });
          continue;
        }
        try {
          await this.loadRecord(profile.id, extensionId);
          results.push({ profileId: profile.id, profileName: profile.name, status: 'updated' });
        } catch (error) {
          results.push({
            profileId: profile.id,
            profileName: profile.name,
            status: 'error',
            error: error.message,
          });
        }
      }
      this.onChange();
      return results;
    });
  }

  async refreshFromStore(extensionId) {
    const shared = this.appStore.settings.sharedExtensions.find(
      (item) => item.id === extensionId,
    );
    if (!shared) {
      throw new Error('Расширение не найдено в общем наборе');
    }
    const crx = await fetchStoreCrx(extensionId);
    const parsed = parseCrx3(crx, extensionId);
    const temp = uniqueTempDir('cerberus-crx-');
    try {
      extractZipBuffer(parsed.zipBuffer, temp);
      return await this.updateShared(extensionId, temp, {
        expectedId: parsed.crxId,
        publicKey: parsed.publicKey,
      });
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  adoptShared(record) {
    if (!record.id) {
      return;
    }
    const shared = this.appStore.settings.sharedExtensions.find((item) => item.id === record.id);
    if (!shared) {
      return;
    }
    shared.sourcePath = record.sourcePath;
    shared.name = record.name;
    shared.version = record.version;
    shared.description = record.description;
    shared.permissions = record.permissions;
    shared.permissionsRaw = record.permissionsRaw;
    this.appStore.save();
  }

  upsertShared(record) {
    if (!record.id) {
      throw new Error('Не удалось определить идентификатор расширения');
    }
    const list = this.appStore.settings.sharedExtensions;
    const index = list.findIndex((item) => item.id === record.id);
    const entry = {
      id: record.id,
      name: record.name,
      version: record.version,
      description: record.description,
      manifestVersion: record.manifestVersion,
      sourcePath: record.sourcePath,
      permissions: record.permissions,
      permissionsRaw: record.permissionsRaw,
      keyed: record.keyed !== false,
      addedAt: index >= 0 ? list[index].addedAt : new Date().toISOString(),
    };
    if (index >= 0) {
      list[index] = entry;
    } else {
      list.push(entry);
    }
    this.appStore.save();
    return entry;
  }

  removeShared(extensionId) {
    this.appStore.settings.sharedExtensions = this.appStore.settings.sharedExtensions.filter(
      (item) => item.id !== extensionId,
    );
    this.appStore.save();
    this.onChange();
  }

  getShared(extensionId) {
    return this.appStore.settings.sharedExtensions.find((item) => item.id === extensionId) || null;
  }
}

function parseStoreId(input) {
  const value = String(input || '').trim();
  if (ID_PATTERN.test(value)) {
    return value;
  }
  const storeId = parseOfficialStoreId(value);
  if (storeId) {
    return storeId;
  }
  throw new Error(
    'Введите идентификатор расширения из 32 символов или ссылку на официальную страницу Chrome Web Store (chromewebstore.google.com).',
  );
}

async function fetchStoreCrx(extensionId) {
  const chromeVersion = process.versions.chrome || '156.0.0.0';
  const url =
    'https://clients2.google.com/service/update2/crx' +
    `?response=redirect&prodversion=${encodeURIComponent(chromeVersion)}` +
    `&acceptformat=crx3&x=id%3D${extensionId}%26uc`;
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`Chrome Web Store вернул ошибку ${response.status}`);
  }
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > 64 * 1024 * 1024) {
    throw new Error('Файл расширения слишком большой');
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 64 * 1024 * 1024) {
    throw new Error('Файл расширения слишком большой');
  }
  return buffer;
}

module.exports = {
  ExtensionManager,
  extractZipBuffer,
  extensionIdForPath,
  fetchStoreCrx,
  findManifestRoot,
  parseStoreId,
  permissionDetails,
};
