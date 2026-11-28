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
  getState: () => invoke('browser:state'),
  windowControl: process.platform === 'win32'
    ? (action) => invoke('window:control', { action })
    : undefined,
  newTab: (url) => invoke('browser:new-tab', url ? { url } : {}),
  navigate: (input) => invoke('browser:navigate', { input }),
  suggest: (query) => invoke('browser:suggest', { query }),
  closeTab: (tabId) => invoke('browser:close-tab', { tabId }),
  activateTab: (tabId) => invoke('browser:activate-tab', { tabId }),
  reorderTabs: (ids) => invoke('browser:reorder-tabs', { ids }),
  togglePin: (tabId) => invoke('browser:toggle-pin', { tabId }),
  duplicateTab: (tabId) => invoke('browser:duplicate-tab', { tabId }),
  closeOtherTabs: (tabId) => invoke('browser:close-other-tabs', { tabId }),
  reopenClosedTab: () => invoke('browser:reopen-closed-tab'),
  showTabMenu: (tabId) => invoke('browser:tab-menu', { tabId }),
  createGroup: (tabId, name, color) => invoke('browser:group-create', { tabId, name, color }),
  setGroup: (tabId, groupId) => invoke('browser:group-set', { tabId, groupId }),
  updateGroup: (groupId, data) => invoke('browser:group-update', { groupId, ...data }),
  ungroup: (groupId) => invoke('browser:group-ungroup', { groupId }),
  back: () => invoke('browser:back'),
  forward: () => invoke('browser:forward'),
  reload: () => invoke('browser:reload'),
  hardReload: () => invoke('browser:hard-reload'),
  stop: () => invoke('browser:stop'),
  retryTab: () => invoke('browser:retry-tab'),
  findInPage: (text, options) =>
    invoke('browser:find', {
      text,
      forward: options ? options.forward !== false : true,
      findNext: Boolean(options && options.findNext),
    }),
  stopFind: () => invoke('browser:find-stop'),
  setFindBarOpen: (open) => invoke('browser:find-bar', { open }),
  printPage: () => invoke('browser:print'),
  zoomPage: (direction) => invoke('browser:zoom', { direction }),
  toggleBookmarksBar: () => invoke('browser:toggle-bookmarks-bar'),
  beginOverlay: () => invoke('browser:overlay', { open: true }),
  endOverlay: () => invoke('browser:overlay', { open: false }),
  showToast: (message, type) => invoke('browser:toast', { message, type }),
  setDarkTheme: (dark) => invoke('browser:theme-dark', { dark }),
  showBookmarkMenu: (id) => invoke('browser:bookmark-menu', { id }),
  copyUrl: () => invoke('browser:copy-url'),
  toggleBookmark: () => invoke('browser:toggle-bookmark'),
  openPanel: (panel) => invoke('browser:open-panel', { panel }),
  closePanel: () => invoke('browser:close-panel'),
  panelData: (panel, query) => invoke('browser:panel-data', { panel, query: query || '' }),
  removeHistory: (id) => invoke('browser:history-remove', { id }),
  clearHistory: () => invoke('browser:history-clear'),
  removeBookmark: (id) => invoke('browser:bookmark-remove', { id }),
  updateBookmark: (id, title) => invoke('browser:bookmark-update', { id, title }),
  addShortcut: (bookmarkId) => invoke('browser:shortcut-add', { bookmarkId }),
  updateShortcut: (id, title) => invoke('browser:shortcut-update', { id, title }),
  removeShortcut: (id) => invoke('browser:shortcut-remove', { id }),
  deleteShortcutBookmark: (id) => invoke('browser:shortcut-delete-bookmark', { id }),
  showShortcutMenu: (id) => invoke('browser:shortcut-menu', { id }),
  downloadAction: (id, action) => invoke('browser:download-action', { id, action }),
  clearDownloads: () => invoke('browser:downloads-clear'),
  setPermission: (permission, value) =>
    invoke('browser:set-permission', { permission, value }),
  setBlockThirdPartyCookies: (value) =>
    invoke('browser:set-block-third-party-cookies', { value }),
  setAdblockEnabled: (value) => invoke('browser:set-adblock-enabled', { value }),
  setAdblockException: (site, value) =>
    invoke('browser:set-adblock-exception', { site, value }),
  resetPermissionDecisions: () => invoke('browser:reset-permission-decisions'),
  clearSiteData: (scope) => invoke('browser:clear-site-data', { scope }),
  toggleFireproof: () => invoke('browser:toggle-fireproof'),
  addFireproofSite: (site) => invoke('browser:fireproof-add', { site }),
  removeFireproofSite: (site) => invoke('browser:fireproof-remove', { site }),
  dismissFireproofPrompt: () => invoke('browser:fireproof-prompt-dismiss'),
  setProfileType: (type) => invoke('browser:set-profile-type', { type }),
  setSharedPasswords: (value) => invoke('browser:set-shared-passwords', { value }),
  burnData: (period) => invoke('browser:burn-data', { period }),
  savePassword: (data) => invoke('browser:password-save', data),
  revealPassword: (id) => invoke('browser:password-reveal', { id }),
  removePassword: (id) => invoke('browser:password-remove', { id }),
  exportPasswords: () => invoke('browser:password-export'),
  importPasswords: () => invoke('browser:password-import'),
  openAutofill: () => invoke('browser:autofill-open'),
  chooseAutofillAccount: (requestId, accountId) =>
    invoke('browser:autofill-choose', { requestId, accountId }),
  cancelAutofill: (requestId, options) =>
    invoke('browser:autofill-cancel', {
      requestId,
      focus: Boolean(options && options.focus),
    }),
  focusAutofillPage: () => invoke('browser:autofill-focus'),
  installExtension: (kind) => invoke('browser:install-extension', { kind }),
  installExtensionStore: (input) => invoke('browser:install-extension-store', { input }),
  applyExtension: (id) => invoke('browser:apply-extension', { id }),
  toggleExtension: (id, enabled) => invoke('browser:toggle-extension', { id, enabled }),
  pinExtension: (id) => invoke('browser:pin-extension', { id }),
  unpinExtension: (id) => invoke('browser:unpin-extension', { id }),
  launchExtension: (id, anchor) => invoke('browser:launch-extension', { id, anchor }),
  removeExtension: (id) => invoke('browser:remove-extension', { id }),
  retryExtension: (id) => invoke('browser:retry-extension', { id }),
  updateExtensionStore: (id) => invoke('browser:update-extension-store', { id }),
  updateExtensionFile: (id) => invoke('browser:update-extension-file', { id }),
  removeSharedExtension: (id) => invoke('browser:remove-shared-extension', { id }),
  applySharedExtension: (id) => invoke('browser:apply-shared-extension', { id }),
  openManager: () => invoke('browser:open-manager'),
  newWindow: () => invoke('browser:new-window'),
  newPrivateWindow: () => invoke('browser:new-private-window'),
  closeProfile: () => invoke('browser:close-profile'),
  setAppearance: (data) => invoke('browser:set-appearance', data),
  setPalette: (id) => invoke('browser:set-palette', { id }),
  quit: () => invoke('browser:quit'),
  openExternal: (url) => invoke('browser:open-external', { url }),
  setTheme: (theme) => invoke('browser:set-theme', { theme }),
  setSearchEngine: (engine) => invoke('browser:set-search-engine', { engine }),
  setFreezeSettings: (data) => invoke('browser:set-freeze-settings', data),
  themeList: () => invoke('browser:theme-list'),
  setCustomTheme: (id) => invoke('browser:set-custom-theme', { id }),
  saveTheme: (theme) => invoke('browser:theme-save', { theme }),
  deleteTheme: (id) => invoke('browser:theme-delete', { id }),
  importTheme: () => invoke('browser:theme-import'),
  exportTheme: (id) => invoke('browser:theme-export', { id }),
  setIconPack: (id) => invoke('browser:set-icon-pack', { id }),
  iconPackList: () => invoke('browser:icon-pack-list'),
  saveIconPack: (pack) => invoke('browser:icon-pack-save', { pack }),
  deleteIconPack: (id) => invoke('browser:icon-pack-delete', { id }),
  importIconPack: () => invoke('browser:icon-pack-import'),
  exportIconPack: (id) => invoke('browser:icon-pack-export', { id }),
  openDataFolder: () => invoke('browser:open-data-folder'),
  openProfileFolder: () => invoke('browser:open-profile-folder'),
  onState: (callback) => subscribe('browser:state', callback),
  onToast: (callback) => subscribe('browser:toast', callback),
  onFocusAddress: (callback) => subscribe('browser:focus-address', callback),
  onEditGroup: (callback) => subscribe('browser:edit-group', callback),
  onEditShortcut: (callback) => subscribe('browser:edit-shortcut', callback),
  onOpenFind: (callback) => subscribe('browser:open-find', callback),
  onFindResult: (callback) => subscribe('browser:find-result', callback),
  onPasswordPrompt: (callback) => subscribe('browser:password-prompt', callback),
  onAutofillOffer: (callback) => subscribe('browser:autofill-offer', callback),
  onAutofillClose: (callback) => subscribe('browser:autofill-close', callback),
};

contextBridge.exposeInMainWorld('cerberus', api);
