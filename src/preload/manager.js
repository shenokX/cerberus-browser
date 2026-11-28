'use strict';

const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, payload) {
  const result = await ipcRenderer.invoke(channel, payload);
  if (!result || result.ok !== true) {
    throw new Error(result && result.error ? result.error : 'Не удалось выполнить действие');
  }
  return result.value;
}

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  getState: () => invoke('manager:state'),
  windowControl: process.platform === 'win32'
    ? (action) => invoke('window:control', { action })
    : undefined,
  createProfile: (data) => invoke('manager:create-profile', data),
  updateProfile: (data) => invoke('manager:update-profile', data),
  deleteProfile: (id) => invoke('manager:delete-profile', { id }),
  openProfile: (id) => invoke('manager:open-profile', { id }),
  newWindow: (id) => invoke('manager:new-window', { id }),
  freezeProfile: (id) => invoke('manager:freeze-profile', { id }),
  newPrivateWindow: () => invoke('manager:new-private-window'),
  setAppearance: (data) => invoke('manager:set-appearance', data),
  setTheme: (theme) => invoke('manager:set-theme', { theme }),
  setPalette: (id) => invoke('manager:set-palette', { id }),
  setCustomTheme: (id) => invoke('manager:set-custom-theme', { id }),
  themeList: () => invoke('manager:theme-list'),
  saveTheme: (theme) => invoke('manager:theme-save', { theme }),
  deleteTheme: (id) => invoke('manager:theme-delete', { id }),
  importTheme: () => invoke('manager:theme-import'),
  exportTheme: (id) => invoke('manager:theme-export', { id }),
  setIconPack: (id) => invoke('manager:set-icon-pack', { id }),
  iconPackList: () => invoke('manager:icon-pack-list'),
  saveIconPack: (pack) => invoke('manager:icon-pack-save', { pack }),
  deleteIconPack: (id) => invoke('manager:icon-pack-delete', { id }),
  importIconPack: () => invoke('manager:icon-pack-import'),
  exportIconPack: (id) => invoke('manager:icon-pack-export', { id }),
  setDarkTheme: (dark) => invoke('manager:theme-dark', { dark }),
  setSearchEngine: (engine) => invoke('manager:set-search-engine', { engine }),
  setKeepProfilePickerOpen: (value) =>
    invoke('manager:set-keep-picker-open', { value: Boolean(value) }),
  setExternalLinkMode: (mode) => invoke('manager:set-external-link-mode', { mode }),
  setBookmarksBar: (value) => invoke('manager:set-bookmarks-bar', { value: Boolean(value) }),
  setFreezeSettings: (data) => invoke('manager:set-freeze-settings', data),
  clearPendingLink: () => invoke('manager:clear-pending-link'),
  getDefaultBrowserStatus: () => invoke('manager:default-browser-status'),
  openDefaultApps: () => invoke('manager:open-default-apps'),
  getStartupStatus: () => invoke('manager:startup-status'),
  setStartupEnabled: (enabled) =>
    invoke('manager:set-startup-enabled', { enabled: Boolean(enabled) }),
  getPasswords: () => invoke('manager:passwords-list'),
  savePassword: (data) => invoke('manager:password-save', data),
  revealPassword: (id) => invoke('manager:password-reveal', { id }),
  removePassword: (id) => invoke('manager:password-remove', { id }),
  importPasswords: () => invoke('manager:password-import'),
  exportPasswords: () => invoke('manager:password-export'),
  getExtensions: (profileId) => invoke('manager:extensions-list', { profileId }),
  installExtension: (profileId, kind) =>
    invoke('manager:extension-install', { profileId, kind }),
  installExtensionFromStore: (profileId, input) =>
    invoke('manager:extension-install-store', { profileId, input }),
  toggleExtension: (profileId, id, enabled) =>
    invoke('manager:extension-toggle', { profileId, id, enabled: Boolean(enabled) }),
  removeExtension: (profileId, id) =>
    invoke('manager:extension-remove', { profileId, id }),
  retryExtension: (profileId, id) =>
    invoke('manager:extension-retry', { profileId, id }),
  applyExtensionShared: (profileId, id) =>
    invoke('manager:extension-apply-shared', { profileId, id }),
  pinExtension: (profileId, id) => invoke('manager:extension-pin', { profileId, id }),
  unpinExtension: (profileId, id) => invoke('manager:extension-unpin', { profileId, id }),
  launchExtension: (profileId, id) =>
    invoke('manager:extension-launch', { profileId, id }),
  updateExtensionStore: (profileId, id) =>
    invoke('manager:extension-update-store', { profileId, id }),
  updateExtensionFile: (profileId, id) =>
    invoke('manager:extension-update-file', { profileId, id }),
  removeSharedExtension: (profileId, id) =>
    invoke('manager:extension-remove-shared', { profileId, id }),
  setAdblockSettings: (data) => invoke('manager:set-adblock-settings', data || {}),
  openDataFolder: () => invoke('manager:open-data-folder'),
  chooseDataFolder: () => invoke('manager:choose-data-folder'),
  setDataFolder: (path) => invoke('manager:set-data-folder', { path }),
  openProfileFolder: (id) => invoke('manager:open-profile-folder', { id }),
  quit: () => invoke('manager:quit'),
  onState: (callback) => subscribe('manager:state', callback),
  onToast: (callback) => subscribe('manager:toast', callback),
};

contextBridge.exposeInMainWorld('cerberusManager', api);
