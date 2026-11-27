'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { readJson, writeJson } = require('./atomic');
const { normalizeExceptions } = require('./adblock');
const { ensureDataDirs, profileDir, profileFile } = require('./paths');
const appearance = require('../shared/appearance');
const catalog = require('../shared/catalog');

const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

function normalizePinnedExtensions(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const result = [];
  for (const item of value) {
    if (
      typeof item !== 'string' ||
      !EXTENSION_ID_PATTERN.test(item) ||
      result.includes(item)
    ) {
      continue;
    }
    result.push(item);
  }
  return result.slice(0, 40);
}

const DEFAULT_PERMISSIONS = {
  camera: 'ask',
  microphone: 'ask',
  geolocation: 'ask',
  notifications: 'ask',
};

const DEFAULT_APP_SETTINGS = {
  schemaVersion: 1,
  theme: 'system',
  accent: 'auto',
  palette: 'cerberus',
  iconPack: 'line',
  iconScale: 'normal',
  animations: true,
  tabIcons: true,
  searchEngine: 'duckduckgo',
  sharedExtensions: [],
  managerBounds: null,
  firstRunCompleted: false,
  keepProfilePickerOpen: true,
  externalLinkMode: 'ask',
  bookmarksBar: false,
  tabFreezeMinutes: 10,
  freezePinnedTabs: false,
  freezeWhitelist: [],
  customTheme: '',
  adblockEnabled: true,
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeProfile(raw) {
  const permissions = { ...DEFAULT_PERMISSIONS };
  if (raw.permissions && typeof raw.permissions === 'object') {
    for (const key of Object.keys(permissions)) {
      if (['ask', 'allow', 'block'].includes(raw.permissions[key])) {
        permissions[key] = raw.permissions[key];
      }
    }
  }
  const fireproofSites = Array.isArray(raw.fireproofSites)
    ? [...new Set(raw.fireproofSites.map((item) => String(item || '').trim().toLowerCase()))].filter(
        Boolean,
      )
    : [];
  return {
    schemaVersion: 1,
    id: raw.id,
    name: String(raw.name || 'Профиль').slice(0, 40),
    color: catalog.normalizeColorId(raw.color),
    icon: catalog.normalizeIconId(raw.icon),
    type: raw.type === 'burn' ? 'burn' : 'normal',
    sharedPasswords: raw.sharedPasswords !== false,
    fireproofSites,
    fireproofPromptDismissed: Boolean(raw.fireproofPromptDismissed),
    burnPending: Boolean(raw.burnPending),
    frozen: Boolean(raw.frozen),
    frozenAt: raw.frozenAt || null,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || new Date().toISOString(),
    lastOpenedAt: raw.lastOpenedAt || null,
    permissions,
    permissionDecisions:
      raw.permissionDecisions && typeof raw.permissionDecisions === 'object'
        ? raw.permissionDecisions
        : {},
    blockThirdPartyCookies: raw.blockThirdPartyCookies !== false,
    adblockExceptions: normalizeExceptions(raw.adblockExceptions),
    extensions: Array.isArray(raw.extensions) ? raw.extensions : [],
    pinnedExtensions: normalizePinnedExtensions(raw.pinnedExtensions),
  };
}

function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const settings = { ...DEFAULT_APP_SETTINGS, ...source };
  if (!['system', 'light', 'dark'].includes(settings.theme)) {
    settings.theme = 'system';
  }
  settings.accent = catalog.normalizeAccentId(settings.accent);
  settings.iconScale = catalog.normalizeIconScale(settings.iconScale);
  const customTheme =
    typeof settings.customTheme === 'string' && /^[a-z0-9-]{1,48}$/.test(settings.customTheme)
      ? settings.customTheme
      : '';
  const paletteProvided =
    typeof source.palette === 'string' && source.palette.trim().length > 0;
  if (paletteProvided) {
    settings.palette = appearance.normalizePaletteId(source.palette);
  } else {
    settings.palette = customTheme || appearance.paletteForAccent(settings.accent);
  }
  const iconPackProvided =
    typeof source.iconPack === 'string' && source.iconPack.trim().length > 0;
  settings.iconPack = iconPackProvided
    ? appearance.normalizeIconPackId(source.iconPack)
    : 'line';
  settings.customTheme = appearance.isBuiltinPalette(settings.palette) ? '' : settings.palette;
  settings.animations = settings.animations !== false;
  settings.tabIcons = settings.tabIcons !== false;
  if (!catalog.SEARCH_ENGINES[settings.searchEngine]) {
    settings.searchEngine = 'duckduckgo';
  }
  if (!Array.isArray(settings.sharedExtensions)) {
    settings.sharedExtensions = [];
  }
  settings.bookmarksBar = Boolean(settings.bookmarksBar);
  settings.externalLinkMode =
    settings.externalLinkMode === 'recent' ? 'recent' : 'ask';
  const freeze = Number(settings.tabFreezeMinutes);
  settings.tabFreezeMinutes =
    Number.isFinite(freeze) && freeze >= -1 && freeze <= 1440 ? Math.round(freeze) : 10;
  settings.freezePinnedTabs = Boolean(settings.freezePinnedTabs);
  settings.freezeWhitelist = Array.isArray(settings.freezeWhitelist)
    ? [...new Set(settings.freezeWhitelist.map((item) => String(item || '').trim().toLowerCase()))]
        .filter(Boolean)
        .slice(0, 100)
    : [];
  settings.adblockEnabled = settings.adblockEnabled !== false;
  return settings;
}

class AppStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    ensureDataDirs(dataDir);
    this.filePath = path.join(dataDir, 'app.json');
    this.settings = normalizeSettings(readJson(this.filePath, clone(DEFAULT_APP_SETTINGS)));
  }

  save() {
    writeJson(this.filePath, this.settings);
  }

  update(patch) {
    this.settings = normalizeSettings({ ...this.settings, ...patch });
    this.save();
    return this.settings;
  }
}

class ProfileStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.profiles = new Map();
    this.loadAll();
  }

  loadAll() {
    const dir = path.join(this.dataDir, 'profiles');
    fs.mkdirSync(dir, { recursive: true });
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const filePath = path.join(dir, entry.name, 'profile.json');
      const raw = readJson(filePath, null);
      if (!raw || !raw.id) {
        continue;
      }
      try {
        this.profiles.set(raw.id, normalizeProfile(raw));
      } catch (error) {
        console.warn(`Профиль ${entry.name} пропущен:`, error.message);
      }
    }
  }

  list() {
    return [...this.profiles.values()].sort((left, right) => {
      return String(right.lastOpenedAt || right.createdAt).localeCompare(
        String(left.lastOpenedAt || left.createdAt),
      );
    });
  }

  get(profileId) {
    const profile = this.profiles.get(profileId);
    if (!profile) {
      throw new Error('Профиль не найден');
    }
    return profile;
  }

  save(profile) {
    const normalized = normalizeProfile(profile);
    normalized.updatedAt = new Date().toISOString();
    writeJson(profileFile(this.dataDir, normalized.id, 'profile.json'), normalized);
    this.profiles.set(normalized.id, normalized);
    return normalized;
  }

  create({ name, color, icon, type }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      throw new Error('Введите название профиля');
    }
    if (cleanName.length > 40) {
      throw new Error('Название профиля не должно быть длиннее 40 символов');
    }
    const duplicate = this.list().some(
      (profile) => profile.name.toLocaleLowerCase('ru') === cleanName.toLocaleLowerCase('ru'),
    );
    if (duplicate) {
      throw new Error('Профиль с таким названием уже существует');
    }
    const profile = normalizeProfile({
      id: crypto.randomUUID(),
      name: cleanName,
      color,
      icon,
      type,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastOpenedAt: null,
    });
    fs.mkdirSync(profileDir(this.dataDir, profile.id), { recursive: true });
    this.save(profile);
    return profile;
  }

  update(profileId, patch) {
    const current = this.get(profileId);
    const next = { ...current };
    if (patch.name !== undefined) {
      const cleanName = String(patch.name || '').trim();
      if (!cleanName) {
        throw new Error('Введите название профиля');
      }
      if (cleanName.length > 40) {
        throw new Error('Название профиля не должно быть длиннее 40 символов');
      }
      const duplicate = this.list().some(
        (profile) =>
          profile.id !== profileId &&
          profile.name.toLocaleLowerCase('ru') === cleanName.toLocaleLowerCase('ru'),
      );
      if (duplicate) {
        throw new Error('Профиль с таким названием уже существует');
      }
      next.name = cleanName;
    }
    if (patch.color !== undefined) {
      if (!catalog.PROFILE_COLORS.some((item) => item.id === patch.color)) {
        throw new Error('Неизвестный цвет профиля');
      }
      next.color = patch.color;
    }
    if (patch.icon !== undefined) {
      if (!catalog.PROFILE_ICONS.some((item) => item.id === patch.icon)) {
        throw new Error('Неизвестная иконка профиля');
      }
      next.icon = patch.icon;
    }
    if (patch.type !== undefined) {
      next.type = patch.type === 'burn' ? 'burn' : 'normal';
    }
    if (patch.sharedPasswords !== undefined) {
      next.sharedPasswords = Boolean(patch.sharedPasswords);
    }
    if (patch.fireproofSites !== undefined) {
      next.fireproofSites = Array.isArray(patch.fireproofSites)
        ? [...new Set(patch.fireproofSites.map((item) => String(item || '').trim().toLowerCase()))].filter(
            Boolean,
          )
        : [];
    }
    if (patch.fireproofPromptDismissed !== undefined) {
      next.fireproofPromptDismissed = Boolean(patch.fireproofPromptDismissed);
    }
    if (patch.burnPending !== undefined) {
      next.burnPending = Boolean(patch.burnPending);
    }
    if (patch.frozen !== undefined) {
      next.frozen = Boolean(patch.frozen);
      next.frozenAt = next.frozen ? patch.frozenAt || new Date().toISOString() : null;
    }
    if (patch.permissions !== undefined) {
      for (const [key, value] of Object.entries(patch.permissions)) {
        if (key in DEFAULT_PERMISSIONS && ['ask', 'allow', 'block'].includes(value)) {
          next.permissions[key] = value;
        }
      }
    }
    if (patch.permissionDecisions !== undefined) {
      next.permissionDecisions = patch.permissionDecisions;
    }
    if (patch.blockThirdPartyCookies !== undefined) {
      next.blockThirdPartyCookies = Boolean(patch.blockThirdPartyCookies);
    }
    if (patch.adblockExceptions !== undefined) {
      next.adblockExceptions = normalizeExceptions(patch.adblockExceptions);
    }
    if (patch.extensions !== undefined) {
      next.extensions = patch.extensions;
    }
    if (patch.pinnedExtensions !== undefined) {
      next.pinnedExtensions = normalizePinnedExtensions(patch.pinnedExtensions);
    }
    return this.save(next);
  }

  markOpened(profileId) {
    const profile = this.get(profileId);
    profile.lastOpenedAt = new Date().toISOString();
    profile.frozen = false;
    profile.frozenAt = null;
    return this.save(profile);
  }

  markFrozen(profileId) {
    const profile = this.get(profileId);
    profile.frozen = true;
    profile.frozenAt = new Date().toISOString();
    return this.save(profile);
  }

  remove(profileId) {
    const profile = this.get(profileId);
    const trashDir = path.join(this.dataDir, 'trash');
    fs.mkdirSync(trashDir, { recursive: true });
    const stamp = `${profile.id}-${Date.now()}`;
    const targets = [
      profileDir(this.dataDir, profile.id),
      path.join(this.dataDir, 'Partitions', `profile-${profile.id}`),
      path.join(this.dataDir, 'Partitions', `persist:profile-${profile.id}`),
    ];
    for (const target of targets) {
      if (!fs.existsSync(target)) {
        continue;
      }
      const destination = path.join(
        trashDir,
        `${stamp}-${path.basename(target).replace(/[^a-z0-9_.-]/gi, '_')}`,
      );
      try {
        fs.renameSync(target, destination);
      } catch {
        try {
          fs.rmSync(target, {
            recursive: true,
            force: true,
            maxRetries: 2,
            retryDelay: 100,
          });
        } catch {
          // Каталог занят процессом Chromium. Его удалит очистка при следующем запуске.
        }
      }
    }
    this.profiles.delete(profile.id);
  }
}

class SessionStore {
  constructor(dataDir, profileId) {
    this.dataDir = dataDir;
    this.profileId = profileId;
    this.filePath = profileFile(dataDir, profileId, 'session.json');
    this.timer = null;
    this.data = this.read();
  }

  defaults() {
    return {
      schemaVersion: 1,
      cleanExit: true,
      windows: [],
      lastActiveWindowId: null,
      closedTabs: [],
      savedAt: null,
    };
  }

  read() {
    const raw = readJson(this.filePath, null);
    if (!raw || typeof raw !== 'object') {
      return this.defaults();
    }
    return {
      ...this.defaults(),
      ...raw,
      windows: Array.isArray(raw.windows) ? raw.windows : [],
      closedTabs: Array.isArray(raw.closedTabs) ? raw.closedTabs : [],
    };
  }

  saveNow(cleanExit) {
    if (typeof cleanExit === 'boolean') {
      this.data.cleanExit = cleanExit;
    }
    this.data.savedAt = new Date().toISOString();
    writeJson(this.filePath, this.data);
  }

  scheduleSave(cleanExit) {
    if (typeof cleanExit === 'boolean') {
      this.data.cleanExit = cleanExit;
    }
    this.data.savedAt = new Date().toISOString();
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      writeJson(this.filePath, this.data);
    }, 400);
    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  flush(cleanExit) {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.saveNow(cleanExit);
  }

  recoveryPath() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return path.join(this.dataDir, 'recovery', `session-${this.profileId}-${stamp}.json`);
  }

  saveRecoveryCopy() {
    const target = this.recoveryPath();
    writeJson(target, this.data);
    return target;
  }

  reset() {
    this.data = this.defaults();
    this.saveNow(true);
  }
}

class HistoryStore {
  constructor(dataDir, profileId) {
    this.filePath = profileFile(dataDir, profileId, 'history.json');
    this.timer = null;
    this.data = readJson(this.filePath, { schemaVersion: 1, entries: [] });
    if (!Array.isArray(this.data.entries)) {
      this.data.entries = [];
    }
  }

  scheduleSave() {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      writeJson(this.filePath, this.data);
    }, 350);
    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    writeJson(this.filePath, this.data);
  }

  add({ url, title, visitedAt }) {
    if (!url || !/^https?:/i.test(url)) {
      return null;
    }
    const timestamp = visitedAt || new Date().toISOString();
    const latest = this.data.entries[0];
    if (latest && latest.url === url && Date.now() - Date.parse(latest.visitedAt) < 15000) {
      latest.visitedAt = timestamp;
      if (title) {
        latest.title = title;
      }
      this.scheduleSave();
      return latest;
    }
    const entry = {
      id: crypto.randomUUID(),
      url,
      title: title || url,
      visitedAt: timestamp,
    };
    this.data.entries.unshift(entry);
    if (this.data.entries.length > 5000) {
      this.data.entries.length = 5000;
    }
    this.scheduleSave();
    return entry;
  }

  updateTitle(url, title) {
    if (!title) {
      return;
    }
    const latest = this.data.entries.find(
      (entry) => entry.url === url && Date.now() - Date.parse(entry.visitedAt) < 30000,
    );
    if (latest) {
      latest.title = title;
      this.scheduleSave();
    }
  }

  list(query, limit = 300) {
    const needle = String(query || '').trim().toLocaleLowerCase('ru');
    const source = needle
      ? this.data.entries.filter(
          (entry) =>
            entry.url.toLocaleLowerCase('ru').includes(needle) ||
            String(entry.title || '').toLocaleLowerCase('ru').includes(needle),
        )
      : this.data.entries;
    return source.slice(0, limit);
  }

  recent(limit = 6) {
    return this.data.entries.slice(0, limit);
  }

  remove(entryId) {
    this.data.entries = this.data.entries.filter((entry) => entry.id !== entryId);
    this.scheduleSave();
  }

  removeSince(cutoff) {
    const threshold = cutoff ? Date.parse(cutoff) : Number.NaN;
    if (Number.isNaN(threshold)) {
      this.clear();
      return;
    }
    this.data.entries = this.data.entries.filter(
      (entry) => Date.parse(entry.visitedAt) < threshold,
    );
    this.flush();
  }

  clear() {
    this.data.entries = [];
    this.flush();
  }
}

class BookmarkStore {
  constructor(dataDir, profileId) {
    this.filePath = profileFile(dataDir, profileId, 'bookmarks.json');
    this.data = readJson(this.filePath, { schemaVersion: 1, items: [], shortcuts: [] });
    if (!Array.isArray(this.data.items)) {
      this.data.items = [];
    }
    if (!Array.isArray(this.data.shortcuts)) {
      this.data.shortcuts = [];
    }
    this.data.shortcuts = this.data.shortcuts.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.bookmarkId === 'string' &&
        typeof item.url === 'string' &&
        /^https?:/i.test(item.url),
    );
  }

  save() {
    writeJson(this.filePath, this.data);
  }

  list(query) {
    const needle = String(query || '').trim().toLocaleLowerCase('ru');
    if (!needle) {
      return [...this.data.items].sort((left, right) =>
        String(right.createdAt).localeCompare(String(left.createdAt)),
      );
    }
    return this.data.items.filter(
      (item) =>
        item.url.toLocaleLowerCase('ru').includes(needle) ||
        String(item.title || '').toLocaleLowerCase('ru').includes(needle),
    );
  }

  isBookmarked(url) {
    return this.data.items.some((item) => item.url === url);
  }

  add(url, title) {
    if (!/^https?:/i.test(url)) {
      throw new Error('Эту страницу нельзя добавить в закладки');
    }
    const existing = this.data.items.find((item) => item.url === url);
    if (existing) {
      return existing;
    }
    const item = {
      id: crypto.randomUUID(),
      url,
      title: title || url,
      createdAt: new Date().toISOString(),
    };
    this.data.items.unshift(item);
    this.save();
    return item;
  }

  update(itemId, patch) {
    const item = this.data.items.find((entry) => entry.id === itemId);
    if (!item) {
      throw new Error('Закладка не найдена');
    }
    if (patch.title !== undefined) {
      item.title = String(patch.title || '').trim().slice(0, 200) || item.url;
      for (const shortcut of this.data.shortcuts) {
        if (shortcut.bookmarkId === itemId && !shortcut.titleCustomized) {
          shortcut.title = item.title;
        }
      }
    }
    this.save();
    return item;
  }

  remove(itemId) {
    this.data.items = this.data.items.filter((item) => item.id !== itemId);
    this.data.shortcuts = this.data.shortcuts.filter(
      (shortcut) => shortcut.bookmarkId !== itemId,
    );
    this.save();
  }

  listShortcuts() {
    return [...this.data.shortcuts];
  }

  addShortcut(bookmarkId) {
    const bookmark = this.data.items.find((item) => item.id === bookmarkId);
    if (!bookmark) {
      throw new Error('Закладка не найдена');
    }
    const existing = this.data.shortcuts.find(
      (shortcut) => shortcut.bookmarkId === bookmarkId,
    );
    if (existing) {
      return existing;
    }
    const shortcut = {
      id: crypto.randomUUID(),
      bookmarkId: bookmark.id,
      url: bookmark.url,
      title: bookmark.title || bookmark.url,
      titleCustomized: false,
      createdAt: new Date().toISOString(),
    };
    this.data.shortcuts.push(shortcut);
    this.save();
    return shortcut;
  }

  updateShortcut(shortcutId, patch) {
    const shortcut = this.data.shortcuts.find((entry) => entry.id === shortcutId);
    if (!shortcut) {
      throw new Error('Быстрая ссылка не найдена');
    }
    if (patch.title !== undefined) {
      shortcut.title =
        String(patch.title || '').trim().slice(0, 200) || shortcut.title || shortcut.url;
      shortcut.titleCustomized = true;
    }
    this.save();
    return shortcut;
  }

  removeShortcut(shortcutId) {
    this.data.shortcuts = this.data.shortcuts.filter(
      (shortcut) => shortcut.id !== shortcutId,
    );
    this.save();
  }
}

module.exports = {
  AppStore,
  BookmarkStore,
  DEFAULT_APP_SETTINGS,
  DEFAULT_PERMISSIONS,
  HistoryStore,
  ProfileStore,
  SessionStore,
};
