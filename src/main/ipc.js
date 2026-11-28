'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { BrowserWindow, ipcMain, shell, dialog } = require('electron');

const catalog = require('../shared/catalog');
const appearance = require('../shared/appearance');
const { normalizeException } = require('./adblock');
const {
  cancelPendingDataLocationChange,
  prepareDataLocationChange,
  validateDataLocationTarget,
} = require('./data-location');
const { profileDir } = require('./paths');
const {
  NEW_TAB_URL,
  isNewTabUrl,
  resolveInput,
  sanitizeExternalUrl,
} = require('./urls');
const { normalizeSite } = require('./passwords');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;
const PANELS = new Set([
  'history',
  'bookmarks',
  'downloads',
  'extensions',
  'passwords',
  'settings',
  'burn',
  'about',
]);
const PROFILE_TYPES = new Set(['normal', 'burn']);
const DOWNLOAD_ACTIONS = new Set(['pause', 'resume', 'cancel', 'remove', 'open', 'show']);
const PERMISSIONS = new Set(['camera', 'microphone', 'geolocation', 'notifications']);
const PERMISSION_VALUES = new Set(['ask', 'allow', 'block']);
const THEMES = new Set(['system', 'light', 'dark']);

function assertObject(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Некорректные данные запроса');
  }
  return payload;
}

function assertString(value, label, maxLength, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') {
    throw new Error(`Поле «${label}» должно быть строкой`);
  }
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) {
    throw new Error(`Заполните поле «${label}»`);
  }
  if (trimmed.length > maxLength) {
    throw new Error(`Поле «${label}» слишком длинное`);
  }
  return trimmed;
}

function assertUuid(value, label) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`Некорректный идентификатор: ${label}`);
  }
  return value;
}

function assertExtensionId(value) {
  if (typeof value !== 'string' || !EXTENSION_ID_PATTERN.test(value)) {
    throw new Error('Некорректный идентификатор расширения');
  }
  return value;
}

function assertAnchor(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const anchor = {
    top: Number(value.top),
    right: Number(value.right),
    bottom: Number(value.bottom),
    left: Number(value.left),
    width: Number(value.width),
    height: Number(value.height),
  };
  if (
    !Number.isFinite(anchor.top) ||
    !Number.isFinite(anchor.right) ||
    !Number.isFinite(anchor.bottom) ||
    !Number.isFinite(anchor.left)
  ) {
    return null;
  }
  return anchor;
}

function assertBoolean(value, label) {
  if (typeof value !== 'boolean') {
    throw new Error(`Поле «${label}» должно быть логическим`);
  }
  return value;
}

function validatePasswordInput(value) {
  if (value === undefined) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new Error('Поле «Пароль» должно быть строкой');
  }
  if (value.length > 1024) {
    throw new Error('Пароль слишком длинный');
  }
  return value;
}

function assertColor(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error('Некорректный цвет');
  }
  return value;
}

function registerIpc(api) {
  const {
    appStore,
    profileStore,
    dataDir,
    adblockService,
    getManagerWindow,
    getControllerForWebContents,
    getPasswordVault,
    getExtensionManager,
    getDefaultBrowserService,
    getStartupService,
    getDataLocation,
    buildManagerState,
    openProfile,
    openPrivateWindow,
    closeProfile,
    deleteProfile,
    requestQuit,
    setTheme,
    setAppearance,
    setPalette,
    setIconPack,
    saveCustomIconPack,
    deleteCustomIconPack,
    setSearchEngine,
    setFreezeSettings,
    setBookmarksBar,
    setExternalLinkMode,
    clearPendingLink,
    setCustomTheme,
    saveCustomTheme,
    deleteCustomTheme,
    themeStore,
    broadcastManager,
    refreshAdblockEverywhere,
  } = api;

  function managerSender(event) {
    const manager = getManagerWindow();
    if (!manager || !manager.win || manager.win.isDestroyed()) {
      throw new Error('Менеджер профилей недоступен');
    }
    if (event.sender !== manager.win.webContents) {
      throw new Error('Недоступное действие для этого окна');
    }
  }

  function controllerSender(event) {
    const controller = getControllerForWebContents(event.sender);
    if (!controller) {
      throw new Error('Недоступное действие для этого окна');
    }
    return controller;
  }

  function handle(channel, callback) {
    ipcMain.handle(channel, async (event, payload) => {
      try {
        const value = await callback(event, payload);
        return { ok: true, value: value === undefined ? null : value };
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        console.error(`[cerberus] IPC ${channel}:`, message);
        return { ok: false, error: message };
      }
    });
  }

  function managerParent() {
    const manager = getManagerWindow();
    return manager && manager.win && !manager.win.isDestroyed() ? manager.win : null;
  }

  function requirePasswordVault() {
    const vault = getPasswordVault();
    if (!vault) {
      throw new Error('Хранилище паролей недоступно');
    }
    return vault;
  }

  function requireExtensions() {
    const extensions = getExtensionManager();
    if (!extensions) {
      throw new Error('Менеджер расширений недоступен');
    }
    return extensions;
  }

  function requireDataLocation() {
    const location = typeof getDataLocation === 'function' ? getDataLocation() : null;
    if (!location || !location.configurable) {
      throw new Error(
        'Папка данных задана параметрами запуска или портативной сборкой и не может быть изменена в настройках',
      );
    }
    return location;
  }

  function requireStartup() {
    const service = typeof getStartupService === 'function' ? getStartupService() : null;
    if (!service) {
      throw new Error('Настройка автозапуска недоступна');
    }
    return service;
  }

  function extensionSnapshot(profileId) {
    const extensions = requireExtensions();
    return {
      profileId,
      installed: extensions.profileList(profileId),
      shared: extensions.sharedList(),
      profiles: profileStore.list().map((profile) => ({
        id: profile.id,
        name: profile.name,
        color: profile.color,
        icon: profile.icon,
      })),
    };
  }

  function profileControllers(profileId) {
    const controllers = new Set();
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win || win.isDestroyed()) {
        continue;
      }
      const controller = getControllerForWebContents(win.webContents);
      if (controller && controller.profile && controller.profile.id === profileId) {
        controllers.add(controller);
      }
    }
    return [...controllers];
  }

  function controllerWindow(controller) {
    return controller && controller.win && !controller.win.isDestroyed()
      ? controller.win
      : null;
  }

  function selectProfileController(profileId) {
    const candidates = profileControllers(profileId)
      .map((controller) => ({ controller, win: controllerWindow(controller) }))
      .filter((item) => item.win);
    const chosen =
      candidates.find((item) => item.win.isVisible() && item.win.isFocused()) ||
      candidates.find((item) => item.win.isVisible()) ||
      candidates[0];
    return chosen ? chosen.controller : null;
  }

  function waitForProfileWindow(profileId, timeoutMs = 10000) {
    const existing = selectProfileController(profileId);
    const existingWindow = controllerWindow(existing);
    if (existing && existingWindow && existingWindow.isVisible()) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const watched = new Set();
      const listeners = [];
      const poll = setInterval(check, 100);
      const timer = setTimeout(() => {
        finish(new Error('Не дождались готовности окна профиля'));
      }, timeoutMs);

      function listen(win, event, handler) {
        win.on(event, handler);
        listeners.push(() => win.removeListener(event, handler));
      }

      function cleanup() {
        clearInterval(poll);
        clearTimeout(timer);
        for (const remove of listeners) {
          remove();
        }
      }

      function finish(error, controller) {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (error) {
          reject(error);
        } else {
          resolve(controller);
        }
      }

      function check() {
        if (settled) {
          return;
        }
        const controller = selectProfileController(profileId);
        const win = controllerWindow(controller);
        if (controller && win && win.isVisible()) {
          finish(null, controller);
          return;
        }
        const windows = profileControllers(profileId).map(controllerWindow);
        if (windows.length > 0 && windows.every((item) => !item)) {
          finish(new Error('Окно профиля закрылось до открытия'));
          return;
        }
        for (const controller of profileControllers(profileId)) {
          const target = controllerWindow(controller);
          if (!target || watched.has(target)) {
            continue;
          }
          watched.add(target);
          for (const event of ['show', 'ready-to-show', 'focus']) {
            listen(target, event, check);
          }
          listen(target, 'closed', check);
        }
      }

      check();
    });
  }

  handle('manager:state', (event) => {
    managerSender(event);
    return buildManagerState();
  });

  handle('window:control', (event, payload) => {
    const manager = managerParent();
    const win = manager?.webContents === event.sender
      ? manager
      : controllerWindow(controllerSender(event));
    if (win?.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Недоступное действие для этого окна');
    }

    switch (assertObject(payload).action) {
      case 'minimize':
        win.minimize();
        break;
      case 'maximize':
        if (win.isMaximized()) {
          win.unmaximize();
        } else {
          win.maximize();
        }
        break;
      case 'close':
        win.close();
        break;
      default:
        throw new Error('Неизвестная команда окна');
    }
  });

  handle('manager:create-profile', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profile = profileStore.create({
      name: assertString(data.name, 'Название', 40),
      color: assertString(data.color, 'Цвет', 32),
      icon: assertString(data.icon, 'Иконка', 32),
      type: PROFILE_TYPES.has(data.type) ? data.type : 'normal',
    });
    appStore.update({ firstRunCompleted: true });
    broadcastManager();
    return { id: profile.id };
  });

  handle('manager:update-profile', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.id, 'профиль');
    const patch = {};
    if (data.name !== undefined) {
      patch.name = assertString(data.name, 'Название', 40);
    }
    if (data.color !== undefined) {
      patch.color = assertString(data.color, 'Цвет', 32);
    }
    if (data.icon !== undefined) {
      patch.icon = assertString(data.icon, 'Иконка', 32);
    }
    if (data.type !== undefined) {
      if (!PROFILE_TYPES.has(data.type)) {
        throw new Error('Неизвестный тип профиля');
      }
      patch.type = data.type;
    }
    profileStore.update(profileId, patch);
    api.refreshProfileEverywhere(profileId);
    broadcastManager();
    return true;
  });

  handle('manager:delete-profile', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.id, 'профиль');
    await deleteProfile(profileId);
    broadcastManager();
    return true;
  });

  handle('manager:open-profile', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.id, 'профиль');
    await openProfile(profileId);
    broadcastManager();
    return true;
  });

  handle('manager:new-window', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.id, 'профиль');
    await openProfile(profileId, { newWindow: true });
    broadcastManager();
    return true;
  });

  handle('manager:freeze-profile', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.id, 'профиль');
    await closeProfile(profileId);
    broadcastManager();
    return true;
  });

  handle('manager:new-private-window', (event) => {
    managerSender(event);
    openPrivateWindow();
    return true;
  });

  handle('manager:set-appearance', (event, payload) => {
    managerSender(event);
    return setAppearance(assertObject(payload));
  });

  handle('manager:set-palette', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return setPalette(assertString(data.id, 'Палитра', 48, { allowEmpty: true }));
  });

  handle('manager:theme-list', (event) => {
    managerSender(event);
    return themeStore.list();
  });

  handle('manager:set-custom-theme', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return setCustomTheme(assertString(data.id, 'Палитра', 48, { allowEmpty: true }));
  });

  handle('manager:theme-save', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return saveCustomTheme(assertObject(data.theme));
  });

  handle('manager:theme-delete', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return deleteCustomTheme(assertString(data.id, 'Палитра', 48));
  });

  handle('manager:theme-import', async (event) => {
    managerSender(event);
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(parent, {
      title: 'Импорт палитры',
      properties: ['openFile'],
      filters: [{ name: 'Палитра Cerberus', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) {
      return null;
    }
    const theme = themeStore.importFile(result.filePaths[0]);
    setCustomTheme(theme.id);
    return theme;
  });

  handle('manager:theme-export', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const id = data.id ? assertString(data.id, 'Палитра', 48) : appStore.settings.palette;
    if (!id || appearance.isBuiltinPalette(id)) {
      throw new Error('Сначала сохраните свою палитру');
    }
    const theme = themeStore.get(id);
    if (!theme) {
      throw new Error('Палитра не найдена');
    }
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(parent, {
      title: 'Экспорт палитры',
      defaultPath: `${theme.id}.json`,
      filters: [{ name: 'Палитра Cerberus', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    themeStore.exportFile(theme.id, result.filePath);
    return result.filePath;
  });

  handle('manager:set-icon-pack', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return setIconPack(assertString(data.id, 'Набор иконок', 48));
  });

  handle('manager:icon-pack-list', (event) => {
    managerSender(event);
    return themeStore.listIconPacks();
  });

  handle('manager:icon-pack-save', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return saveCustomIconPack(assertObject(data.pack));
  });

  handle('manager:icon-pack-delete', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return deleteCustomIconPack(assertString(data.id, 'Набор иконок', 48));
  });

  handle('manager:icon-pack-import', async (event) => {
    managerSender(event);
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(parent, {
      title: 'Импорт набора иконок',
      properties: ['openFile'],
      filters: [{ name: 'Набор иконок Cerberus', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) {
      return null;
    }
    const pack = themeStore.importIconPack(result.filePaths[0]);
    setIconPack(pack.id);
    return pack;
  });

  handle('manager:icon-pack-export', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const id = data.id ? assertString(data.id, 'Набор иконок', 48) : appStore.settings.iconPack;
    const pack = themeStore.iconPackForExport(id);
    if (!pack) {
      throw new Error('Набор иконок не найден');
    }
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(parent, {
      title: 'Экспорт набора иконок',
      defaultPath: `${pack.id}.json`,
      filters: [{ name: 'Набор иконок Cerberus', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    themeStore.exportIconPack(pack.id, result.filePath);
    return result.filePath;
  });

  handle('manager:set-theme', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    if (!THEMES.has(data.theme)) {
      throw new Error('Неизвестная тема');
    }
    setTheme(data.theme);
    return appStore.settings.theme;
  });

  handle('manager:theme-dark', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const manager = getManagerWindow();
    if (manager) {
      manager.setDarkTheme(Boolean(data.dark));
    }
    return true;
  });

  handle('manager:set-search-engine', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    if (typeof data.engine !== 'string' || !catalog.SEARCH_ENGINES[data.engine]) {
      throw new Error('Неизвестная поисковая система');
    }
    setSearchEngine(data.engine);
    return appStore.settings.searchEngine;
  });

  handle('manager:set-keep-picker-open', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    appStore.update({ keepProfilePickerOpen: assertBoolean(data.value, 'Оставлять окно открытым') });
    broadcastManager();
    return appStore.settings.keepProfilePickerOpen;
  });

  handle('manager:set-external-link-mode', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    if (!['ask', 'recent'].includes(data.mode)) {
      throw new Error('Неизвестный режим открытия ссылок');
    }
    return setExternalLinkMode(data.mode);
  });

  handle('manager:set-bookmarks-bar', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return setBookmarksBar(assertBoolean(data.value, 'Панель закладок'));
  });

  handle('manager:set-freeze-settings', (event, payload) => {
    managerSender(event);
    return setFreezeSettings(assertObject(payload));
  });

  handle('manager:clear-pending-link', (event) => {
    managerSender(event);
    clearPendingLink();
    return true;
  });

  handle('manager:default-browser-status', (event) => {
    managerSender(event);
    const service = getDefaultBrowserService();
    if (!service) {
      throw new Error('Статус браузера по умолчанию недоступен');
    }
    return service.status();
  });

  handle('manager:startup-status', (event) => {
    managerSender(event);
    return requireStartup().status();
  });

  handle('manager:set-startup-enabled', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return requireStartup().setEnabled(
      assertBoolean(data.enabled, 'Запуск при входе в Windows'),
    );
  });

  handle('manager:open-default-apps', async (event) => {
    managerSender(event);
    const service = getDefaultBrowserService();
    if (!service) {
      throw new Error('Настройки приложений по умолчанию недоступны');
    }
    await service.openSettings();
    return true;
  });

  handle('manager:passwords-list', (event) => {
    managerSender(event);
    return { items: requirePasswordVault().list() };
  });

  handle('manager:password-save', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const vault = requirePasswordVault();
    vault.save({
      id: data.id === undefined || data.id === null ? undefined : assertUuid(data.id, 'пароль'),
      site: assertString(data.site, 'Сайт', 255),
      username: assertString(data.username, 'Имя пользователя', 200),
      password: validatePasswordInput(data.password),
    });
    return { items: vault.list() };
  });

  handle('manager:password-reveal', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    return requirePasswordVault().reveal(assertUuid(data.id, 'пароль'));
  });

  handle('manager:password-remove', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const vault = requirePasswordVault();
    vault.remove(assertUuid(data.id, 'пароль'));
    return { items: vault.list() };
  });

  handle('manager:password-export', async (event) => {
    managerSender(event);
    const vault = requirePasswordVault();
    const result = await dialog.showSaveDialog(managerParent(), {
      title: 'Экспорт паролей',
      defaultPath: 'cerberus-passwords.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (result.canceled || !result.filePath) {
      return { canceled: true };
    }
    await fs.writeFile(result.filePath, vault.exportCsv(), 'utf8');
    return { canceled: false, path: result.filePath };
  });

  handle('manager:password-import', async (event) => {
    managerSender(event);
    const vault = requirePasswordVault();
    const result = await dialog.showOpenDialog(managerParent(), {
      title: 'Импорт паролей',
      properties: ['openFile'],
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const filePath = result.filePaths[0];
    const stats = await fs.stat(filePath);
    if (stats.size > 5 * 1024 * 1024) {
      throw new Error('Файл больше 5 МБ');
    }
    const text = await fs.readFile(filePath, 'utf8');
    const counts = vault.importCsv(text);
    return { canceled: false, ...counts, items: vault.list() };
  });

  handle('manager:extensions-list', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    profileStore.get(profileId);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-install', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    profileStore.get(profileId);
    if (!['folder', 'file'].includes(data.kind)) {
      throw new Error('Неизвестный способ установки');
    }
    const options =
      data.kind === 'folder'
        ? {
            title: 'Выберите папку с расширением',
            properties: ['openDirectory'],
          }
        : {
            title: 'Выберите файл расширения',
            properties: ['openFile'],
            filters: [{ name: 'Расширения', extensions: ['zip', 'crx'] }],
          };
    const result = await dialog.showOpenDialog(managerParent(), options);
    if (result.canceled || !result.filePaths[0]) {
      return { canceled: true };
    }
    await requireExtensions().installForProfile(profileId, result.filePaths[0]);
    return { canceled: false, ...extensionSnapshot(profileId) };
  });

  handle('manager:extension-install-store', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    profileStore.get(profileId);
    const input = assertString(data.input, 'Ссылка или идентификатор', 2048);
    await requireExtensions().installFromStore(input, profileId);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-toggle', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    const enabled = assertBoolean(data.enabled, 'Состояние');
    await requireExtensions().toggle(profileId, extensionId, enabled);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-remove', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    await requireExtensions().removeFromProfile(profileId, extensionId);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-retry', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    await requireExtensions().retry(profileId, extensionId);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-apply-shared', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    const extensions = requireExtensions();
    extensionSnapshot(profileId);
    let record = profileStore.get(profileId).extensions.find((item) => item.id === extensionId);
    if (!record) {
      record = extensions.getShared(extensionId);
    }
    if (!record) {
      throw new Error('Расширение не найдено');
    }
    extensions.upsertShared(record);
    const profiles = profileStore.list().map((profile) => profile.id);
    await extensions.applyShared(extensionId, profiles);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-pin', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    profileStore.get(profileId);
    requireExtensions().pin(profileId, extensionId);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-unpin', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    profileStore.get(profileId);
    requireExtensions().unpin(profileId, extensionId);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-launch', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    profileStore.get(profileId);
    await openProfile(profileId);
    const controller = await waitForProfileWindow(profileId);
    if (!controller || !controller.profile || controller.profile.id !== profileId) {
      throw new Error('Не удалось открыть профиль для запуска расширения');
    }
    controller.focus();
    return controller.launchExtension(extensionId, null);
  });

  handle('manager:extension-update-store', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    profileStore.get(profileId);
    await requireExtensions().refreshFromStore(extensionId);
    return extensionSnapshot(profileId);
  });

  handle('manager:extension-update-file', async (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    profileStore.get(profileId);
    const extensions = requireExtensions();
    if (!extensions.getShared(extensionId)) {
      throw new Error('Расширение не найдено в общем наборе');
    }
    const result = await dialog.showOpenDialog(managerParent(), {
      title: 'Выберите новую версию расширения',
      properties: ['openFile'],
      filters: [{ name: 'Расширения', extensions: ['zip', 'crx'] }],
    });
    if (result.canceled || !result.filePaths[0]) {
      return { canceled: true, ...extensionSnapshot(profileId) };
    }
    await extensions.updateShared(extensionId, result.filePaths[0]);
    return { canceled: false, ...extensionSnapshot(profileId) };
  });

  handle('manager:extension-remove-shared', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.profileId, 'профиль');
    const extensionId = assertExtensionId(data.id);
    profileStore.get(profileId);
    const extensions = requireExtensions();
    if (!extensions.getShared(extensionId)) {
      throw new Error('Расширение не найдено в общем наборе');
    }
    extensions.removeShared(extensionId);
    return extensionSnapshot(profileId);
  });

  handle('manager:set-adblock-settings', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    let enabled = null;
    if (data.enabled !== undefined) {
      enabled = assertBoolean(data.enabled, 'Блокировка рекламы');
    }
    let profileId = null;
    let exceptions = null;
    if (data.profileId !== undefined) {
      profileId = assertUuid(data.profileId, 'профиль');
      profileStore.get(profileId);
      if (!Array.isArray(data.exceptions) || data.exceptions.length > 200) {
        throw new Error('Некорректный список исключений');
      }
      exceptions = data.exceptions.map((item) => {
        const site = normalizeException(assertString(item, 'Сайт', 255));
        if (!site) {
          throw new Error('Некорректный адрес сайта в исключениях');
        }
        return site;
      });
    }
    if (enabled !== null) {
      appStore.update({ adblockEnabled: enabled });
    }
    if (profileId) {
      profileStore.update(profileId, { adblockExceptions: exceptions });
    }
    if (enabled !== null) {
      refreshAdblockEverywhere();
      if (profileId) {
        refreshAdblockEverywhere(profileId);
      }
    } else if (profileId) {
      refreshAdblockEverywhere(profileId);
    } else {
      broadcastManager();
    }
    return {
      enabled: appStore.settings.adblockEnabled !== false,
      profileId,
      exceptions: profileId ? [...profileStore.get(profileId).adblockExceptions] : null,
      info: adblockService ? adblockService.status() : null,
    };
  });

  handle('manager:choose-data-folder', async (event) => {
    managerSender(event);
    const location = requireDataLocation();
    const result = await dialog.showOpenDialog(managerParent(), {
      title: 'Выберите новую папку данных Cerberus',
      defaultPath: dataDir,
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Выбрать папку',
    });
    if (result.canceled || !result.filePaths[0]) {
      return { canceled: true, current: dataDir };
    }
    const validation = validateDataLocationTarget(dataDir, result.filePaths[0], location.configPath);
    return {
      canceled: false,
      current: dataDir,
      target: validation.targetDir,
      exists: validation.exists,
      empty: validation.empty,
    };
  });

  handle('manager:set-data-folder', async (event, payload) => {
    managerSender(event);
    const location = requireDataLocation();
    const data = assertObject(payload);
    const target = assertString(data.path, 'Папка данных', 4096);
    let prepared = null;
    try {
      prepared = prepareDataLocationChange({
        targetDir: target,
        dataDir,
        configPath: location.configPath,
      });
      const confirmed = await requestQuit({ relaunch: true });
      if (!confirmed) {
        cancelPendingDataLocationChange({
          dataDir,
          configPath: location.configPath,
        });
        return {
          canceled: true,
          restarting: false,
          current: dataDir,
          target: prepared.target,
        };
      }
      return {
        canceled: false,
        restarting: true,
        current: prepared.current,
        target: prepared.target,
      };
    } catch (error) {
      if (prepared) {
        try {
          cancelPendingDataLocationChange({
            dataDir,
            configPath: location.configPath,
          });
        } catch {
          // Исходная папка остаётся рабочей даже если настройку не удалось откатить.
        }
      }
      throw error;
    }
  });

  handle('manager:open-data-folder', (event) => {
    managerSender(event);
    shell.openPath(dataDir);
    return dataDir;
  });

  handle('manager:open-profile-folder', (event, payload) => {
    managerSender(event);
    const data = assertObject(payload);
    const profileId = assertUuid(data.id, 'профиль');
    profileStore.get(profileId);
    shell.openPath(profileDir(dataDir, profileId));
    return true;
  });

  handle('manager:quit', (event) => {
    managerSender(event);
    requestQuit();
    return true;
  });

  handle('browser:state', (event) => {
    return controllerSender(event).buildState();
  });

  handle('browser:new-tab', (event, payload) => {
    const controller = controllerSender(event);
    const data = payload === undefined ? {} : assertObject(payload);
    let target = NEW_TAB_URL;
    if (data.url !== undefined && data.url !== null && String(data.url).trim()) {
      const raw = assertString(data.url, 'Адрес', 4096);
      target = isNewTabUrl(raw) ? NEW_TAB_URL : resolveInput(raw, appStore.settings.searchEngine);
      if (!target) {
        throw new Error('Этот адрес не поддерживается');
      }
    }
    controller.addTab({ url: target, activate: true });
    return true;
  });

  handle('browser:navigate', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.navigate(assertString(data.input, 'Адрес', 4096));
    return true;
  });

  handle('browser:suggest', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.suggest(assertString(data.query, 'Запрос', 200, { allowEmpty: true }));
  });

  handle('browser:close-tab', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.closeTab(assertUuid(data.tabId, 'вкладка'));
    return true;
  });

  handle('browser:activate-tab', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.activateTab(assertUuid(data.tabId, 'вкладка'));
    return true;
  });

  handle('browser:reorder-tabs', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (!Array.isArray(data.ids) || data.ids.length > 200) {
      throw new Error('Некорректный порядок вкладок');
    }
    controller.reorderTabs(data.ids.map((id) => assertUuid(id, 'вкладка')));
    return true;
  });

  handle('browser:toggle-pin', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.togglePin(assertUuid(data.tabId, 'вкладка'));
    return true;
  });

  handle('browser:duplicate-tab', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.duplicateTab(assertUuid(data.tabId, 'вкладка'));
    return true;
  });

  handle('browser:close-other-tabs', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.closeOtherTabs(assertUuid(data.tabId, 'вкладка'));
    return true;
  });

  handle('browser:reopen-closed-tab', (event) => {
    controllerSender(event).reopenClosedTab();
    return true;
  });

  handle('browser:tab-menu', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.showTabContextMenu(assertUuid(data.tabId, 'вкладка'));
    return true;
  });

  handle('browser:group-create', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    const tabId = assertUuid(data.tabId, 'вкладка');
    const name =
      data.name === undefined
        ? `Группа ${controller.groups.length + 1}`
        : assertString(data.name, 'Название группы', 30);
    const color = data.color === undefined ? '#2b6cb0' : assertColor(data.color);
    return controller.createGroup(tabId, name, color);
  });

  handle('browser:group-set', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    const tabId = assertUuid(data.tabId, 'вкладка');
    const groupId = data.groupId === null ? null : assertUuid(data.groupId, 'группа');
    controller.setTabGroup(tabId, groupId);
    return true;
  });

  handle('browser:group-update', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    const groupId = assertUuid(data.groupId, 'группа');
    controller.updateGroup(groupId, {
      name: data.name === undefined ? undefined : assertString(data.name, 'Название группы', 30),
      color: data.color === undefined ? undefined : assertColor(data.color),
    });
    return true;
  });

  handle('browser:group-ungroup', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.ungroup(assertUuid(data.groupId, 'группа'));
    return true;
  });

  handle('browser:back', (event) => {
    controllerSender(event).goBack();
    return true;
  });

  handle('browser:forward', (event) => {
    controllerSender(event).goForward();
    return true;
  });

  handle('browser:reload', (event) => {
    controllerSender(event).reload();
    return true;
  });

  handle('browser:hard-reload', (event) => {
    controllerSender(event).hardReload();
    return true;
  });

  handle('browser:stop', (event) => {
    controllerSender(event).stop();
    return true;
  });

  handle('browser:retry-tab', (event) => {
    return controllerSender(event).retryTab();
  });

  handle('browser:find', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    const text = assertString(data.text, 'Поисковый запрос', 500, { allowEmpty: true });
    return controller.findInPage(text, {
      forward: data.forward !== false,
      findNext: Boolean(data.findNext),
    });
  });

  handle('browser:find-stop', (event) => {
    controllerSender(event).stopFindInPage();
    return true;
  });

  handle('browser:find-bar', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.setFindBarOpen(assertBoolean(data.open, 'Поиск'));
    return true;
  });

  handle('browser:print', (event) => {
    return controllerSender(event).printPage();
  });

  handle('browser:zoom', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    const direction = ['in', 'out', 'reset'].includes(data.direction)
      ? data.direction
      : 'reset';
    return controller.zoomPage(direction);
  });

  handle('browser:toggle-bookmarks-bar', (event) => {
    const controller = controllerSender(event);
    controller.toggleBookmarksBar();
    return controller.appStore.settings.bookmarksBar;
  });

  handle('browser:overlay', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (data.open) {
      return controller.beginOverlay();
    }
    controller.endOverlay();
    return { image: null, hidden: false };
  });

  handle('browser:toast', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.notify(String(data.message || ''), data.type === 'error' ? 'error' : 'info');
    return true;
  });

  handle('browser:theme-dark', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.setDarkTheme(Boolean(data.dark));
    return true;
  });

  handle('browser:bookmark-menu', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.showBookmarkMenu(assertUuid(data.id, 'закладка'));
    return true;
  });

  handle('browser:copy-url', (event) => {
    controllerSender(event).copyUrl();
    return true;
  });

  handle('browser:toggle-bookmark', (event) => {
    controllerSender(event).toggleBookmark();
    return true;
  });

  handle('browser:open-panel', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (!PANELS.has(data.panel)) {
      throw new Error('Неизвестная панель');
    }
    controller.openPanel(data.panel);
    return controller.getPanelData(data.panel, '');
  });

  handle('browser:close-panel', (event) => {
    controllerSender(event).closePanel();
    return true;
  });

  handle('browser:panel-data', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (!PANELS.has(data.panel)) {
      throw new Error('Неизвестная панель');
    }
    const query = data.query === undefined ? '' : assertString(data.query, 'Поиск', 200, { allowEmpty: true });
    return controller.getPanelData(data.panel, query);
  });

  handle('browser:toggle-fireproof', (event) => {
    return controllerSender(event).toggleFireproof();
  });

  handle('browser:fireproof-add', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.addFireproofSite(assertString(data.site, 'Сайт', 255));
    return controller.getPanelData('burn', '');
  });

  handle('browser:fireproof-remove', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.removeFireproofSite(assertString(data.site, 'Сайт', 255));
    return controller.getPanelData('burn', '');
  });

  handle('browser:fireproof-prompt-dismiss', (event) => {
    controllerSender(event).dismissFireproofPrompt();
    return true;
  });

  handle('browser:set-profile-type', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (!PROFILE_TYPES.has(data.type)) {
      throw new Error('Неизвестный тип профиля');
    }
    controller.setProfileType(data.type);
    return controller.getPanelData(controller.panel === 'burn' ? 'burn' : 'settings', '');
  });

  handle('browser:set-shared-passwords', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.setSharedPasswords(assertBoolean(data.value, 'Общие пароли'));
    return controller.getPanelData('settings', '');
  });

  handle('browser:burn-data', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    const period = ['15m', '1h', '24h', 'all'].includes(data.period) ? data.period : 'all';
    await controller.burnData(period);
    return true;
  });

  handle('browser:password-save', (event, payload) => {
    const controller = controllerSender(event);
    const vault = getPasswordVault();
    if (!vault) {
      throw new Error('Хранилище паролей недоступно');
    }
    const data = assertObject(payload);
    vault.save({
      id: data.id === undefined || data.id === null ? undefined : assertUuid(data.id, 'пароль'),
      site: assertString(data.site, 'Сайт', 255),
      username: assertString(data.username, 'Имя пользователя', 200),
      password: validatePasswordInput(data.password),
    });
    controller.pushState();
    return controller.getPanelData('passwords', '');
  });

  handle('browser:password-reveal', (event, payload) => {
    controllerSender(event);
    const vault = getPasswordVault();
    if (!vault) {
      throw new Error('Хранилище паролей недоступно');
    }
    const data = assertObject(payload);
    return vault.reveal(assertUuid(data.id, 'пароль'));
  });

  handle('browser:password-remove', (event, payload) => {
    const controller = controllerSender(event);
    const vault = getPasswordVault();
    if (!vault) {
      throw new Error('Хранилище паролей недоступно');
    }
    const data = assertObject(payload);
    vault.remove(assertUuid(data.id, 'пароль'));
    controller.pushState();
    return controller.getPanelData('passwords', '');
  });

  handle('browser:password-export', async (event) => {
    const controller = controllerSender(event);
    const vault = getPasswordVault();
    if (!vault) {
      throw new Error('Хранилище паролей недоступно');
    }
    const result = await dialog.showSaveDialog(controller.win, {
      title: 'Экспорт паролей',
      defaultPath: 'cerberus-passwords.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (result.canceled || !result.filePath) {
      return { canceled: true };
    }
    await fs.writeFile(result.filePath, vault.exportCsv(), 'utf8');
    return { canceled: false, path: result.filePath };
  });

  handle('browser:password-import', async (event) => {
    const controller = controllerSender(event);
    const vault = getPasswordVault();
    if (!vault) {
      throw new Error('Хранилище паролей недоступно');
    }
    const result = await dialog.showOpenDialog(controller.win, {
      title: 'Импорт паролей',
      properties: ['openFile'],
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const filePath = result.filePaths[0];
    const stats = await fs.stat(filePath);
    if (stats.size > 5 * 1024 * 1024) {
      throw new Error('Файл больше 5 МБ');
    }
    const text = await fs.readFile(filePath, 'utf8');
    const counts = vault.importCsv(text);
    controller.pushState();
    return {
      canceled: false,
      ...counts,
      page: controller.getPanelData('passwords', ''),
    };
  });

  handle('browser:autofill-open', async (event) => {
    const controller = controllerSender(event);
    if (
      controller.win?.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('Недоступное действие для этого окна');
    }
    return controller.openAutofillFromToolbar();
  });

  handle('browser:autofill-choose', (event, payload) => {
    const controller = controllerSender(event);
    if (
      controller.win?.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('Недоступное действие для этого окна');
    }
    const data = assertObject(payload);
    controller.fillAutofillOffer(
      assertUuid(data.requestId, 'запрос'),
      assertUuid(data.accountId, 'аккаунт'),
    );
    return true;
  });

  handle('browser:autofill-cancel', (event, payload) => {
    const controller = controllerSender(event);
    if (
      controller.win?.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('Недоступное действие для этого окна');
    }
    const data = assertObject(payload);
    const offer = controller.cancelAutofillOfferById(
      assertUuid(data.requestId, 'запрос'),
    );
    if (data.focus === true) {
      controller.focusAutofillPage();
    }
    return Boolean(offer);
  });

  handle('browser:autofill-focus', (event) => {
    const controller = controllerSender(event);
    if (
      controller.win?.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('Недоступное действие для этого окна');
    }
    return controller.focusAutofillPage();
  });

  ipcMain.handle('page:autofill-request', (event, payload) => {
    try {
      const controller = getControllerForWebContents(event.sender);
      if (!controller) {
        return { shown: false };
      }
      return controller.requestAutofillFromPage(event, payload);
    } catch {
      return { shown: false };
    }
  });

  ipcMain.on('page:autofill-probe-result', (event, payload) => {
    try {
      const controller = getControllerForWebContents(event.sender);
      if (
        !controller ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        return;
      }
      controller.handleAutofillProbeResult(event.sender, payload);
    } catch {
      // Ответ на проверку формы не должен мешать странице.
    }
  });

  ipcMain.on('page:credentials', (event, payload) => {
    try {
      const controller = getControllerForWebContents(event.sender);
      if (!controller || controller.profile.sharedPasswords === false) {
        return;
      }
      const vault = getPasswordVault();
      if (!vault || !payload || typeof payload !== 'object') {
        return;
      }
      let site;
      try {
        site = normalizeSite(payload.host);
      } catch {
        return;
      }
      const username = String(payload.username || '').trim().slice(0, 200);
      const password = String(payload.password || '');
      if (!site || !username || !password || password.length > 1024) {
        return;
      }
      if (vault.matches(site, username, password)) {
        return;
      }
      controller.promptPassword({
        site,
        username,
        password,
        url: String(payload.url || ''),
      });
    } catch {
      // Подсказка сохранения не должна мешать странице.
    }
  });

  handle('browser:history-remove', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.removeHistory(assertUuid(data.id, 'запись'));
    return true;
  });

  handle('browser:history-clear', (event) => {
    controllerSender(event).clearHistory();
    return true;
  });

  handle('browser:bookmark-remove', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.removeBookmark(assertUuid(data.id, 'закладка'));
    return true;
  });

  handle('browser:bookmark-update', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.updateBookmark(
      assertUuid(data.id, 'закладка'),
      assertString(data.title, 'Название', 200),
    );
    return true;
  });

  handle('browser:shortcut-add', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.addShortcut(assertUuid(data.bookmarkId, 'закладка'));
  });

  handle('browser:shortcut-update', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.updateShortcut(
      assertUuid(data.id, 'быстрая ссылка'),
      assertString(data.title, 'Название', 200),
    );
  });

  handle('browser:shortcut-remove', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.removeShortcut(assertUuid(data.id, 'быстрая ссылка'));
  });

  handle('browser:shortcut-delete-bookmark', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.deleteShortcutBookmark(assertUuid(data.id, 'быстрая ссылка'));
  });

  handle('browser:shortcut-menu', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.showShortcutMenu(assertUuid(data.id, 'быстрая ссылка'));
    return true;
  });

  handle('browser:download-action', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (!DOWNLOAD_ACTIONS.has(data.action)) {
      throw new Error('Неизвестное действие с загрузкой');
    }
    controller.downloadAction(assertUuid(data.id, 'загрузка'), data.action);
    return true;
  });

  handle('browser:downloads-clear', (event) => {
    controllerSender(event).clearDownloads();
    return true;
  });

  handle('browser:set-permission', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (!PERMISSIONS.has(data.permission)) {
      throw new Error('Неизвестное разрешение');
    }
    if (!PERMISSION_VALUES.has(data.value)) {
      throw new Error('Неизвестное значение разрешения');
    }
    await controller.setPermission(data.permission, data.value);
    return controller.getPanelData('settings', '');
  });

  handle('browser:set-block-third-party-cookies', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    await controller.setBlockThirdPartyCookies(assertBoolean(data.value, 'Значение'));
    return controller.getPanelData('settings', '');
  });

  handle('browser:set-adblock-enabled', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    controller.setAdblockEnabled(assertBoolean(data.value, 'Блокировка рекламы'));
    return controller.getPanelData('settings', '');
  });

  handle('browser:set-adblock-exception', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    let site = null;
    if (data.site !== undefined && data.site !== null) {
      site = normalizeException(assertString(data.site, 'Сайт', 255));
      if (!site) {
        throw new Error('Укажите адрес сайта вида example.com');
      }
    }
    return controller.setAdblockException(site, assertBoolean(data.value, 'Исключение'));
  });

  handle('browser:reset-permission-decisions', async (event) => {
    const controller = controllerSender(event);
    await controller.resetPermissionDecisions();
    return controller.getPanelData('settings', '');
  });

  handle('browser:clear-site-data', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (!['site', 'all'].includes(data.scope)) {
      throw new Error('Неизвестный объём очистки');
    }
    await controller.clearSiteData(data.scope);
    return controller.getPanelData('settings', '');
  });

  handle('browser:install-extension', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    if (!['folder', 'file'].includes(data.kind)) {
      throw new Error('Неизвестный способ установки');
    }
    return controller.installExtension(data.kind);
  });

  handle('browser:install-extension-store', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    const input = assertString(data.input, 'Ссылка или идентификатор', 2048);
    return controller.installExtensionFromStore(input);
  });

  handle('browser:apply-extension', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.applyExtensionToAll(assertExtensionId(data.id));
  });

  handle('browser:toggle-extension', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    await controller.toggleExtension(
      assertExtensionId(data.id),
      assertBoolean(data.enabled, 'Состояние'),
    );
    return controller.getPanelData('extensions', '');
  });

  handle('browser:pin-extension', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.pinExtension(assertExtensionId(data.id));
  });

  handle('browser:unpin-extension', (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.unpinExtension(assertExtensionId(data.id));
  });

  handle('browser:launch-extension', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.launchExtension(assertExtensionId(data.id), assertAnchor(data.anchor));
  });

  handle('browser:remove-extension', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    await controller.removeExtension(assertExtensionId(data.id));
    return controller.getPanelData('extensions', '');
  });

  handle('browser:retry-extension', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    await controller.retryExtension(assertExtensionId(data.id));
    return controller.getPanelData('extensions', '');
  });

  handle('browser:update-extension-store', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.refreshSharedFromStore(assertExtensionId(data.id));
  });

  handle('browser:update-extension-file', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.updateSharedExtensionFromFile(assertExtensionId(data.id));
  });

  handle('browser:remove-shared-extension', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    await controller.removeSharedExtension(assertExtensionId(data.id));
    return controller.getPanelData('extensions', '');
  });

  handle('browser:apply-shared-extension', async (event, payload) => {
    const controller = controllerSender(event);
    const data = assertObject(payload);
    return controller.applyExtensionToAll(assertExtensionId(data.id));
  });

  handle('browser:open-manager', (event) => {
    controllerSender(event).openManager();
    return true;
  });

  handle('browser:new-window', (event) => {
    controllerSender(event).newWindow();
    return true;
  });

  handle('browser:close-profile', (event) => {
    controllerSender(event).closeProfile();
    return true;
  });

  handle('browser:quit', (event) => {
    controllerSender(event).quit();
    return true;
  });

  handle('browser:open-external', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    const safe = sanitizeExternalUrl(assertString(data.url, 'Адрес', 4096));
    if (!safe) {
      throw new Error('Этот адрес не поддерживается');
    }
    shell.openExternal(safe);
    return true;
  });

  handle('browser:new-private-window', (event) => {
    controllerSender(event);
    openPrivateWindow();
    return true;
  });

  handle('browser:set-appearance', (event, payload) => {
    controllerSender(event);
    return setAppearance(assertObject(payload));
  });

  handle('browser:set-palette', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    return setPalette(assertString(data.id, 'Палитра', 48, { allowEmpty: true }));
  });

  handle('browser:set-theme', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    if (!THEMES.has(data.theme)) {
      throw new Error('Неизвестная тема');
    }
    setTheme(data.theme);
    return appStore.settings.theme;
  });

  handle('browser:theme-list', (event) => {
    controllerSender(event);
    return themeStore.list();
  });

  handle('browser:set-custom-theme', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    return setCustomTheme(assertString(data.id, 'Тема', 48, { allowEmpty: true }));
  });

  handle('browser:theme-save', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    return saveCustomTheme(assertObject(data.theme));
  });

  handle('browser:theme-delete', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    return deleteCustomTheme(assertString(data.id, 'Тема', 48));
  });

  handle('browser:theme-import', async (event) => {
    controllerSender(event);
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(parent, {
      title: 'Импорт темы',
      properties: ['openFile'],
      filters: [{ name: 'Тема Cerberus', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) {
      return null;
    }
    const theme = themeStore.importFile(result.filePaths[0]);
    setCustomTheme(theme.id);
    return theme;
  });

  handle('browser:theme-export', async (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    const id = data.id
      ? assertString(data.id, 'Палитра', 48)
      : appStore.settings.palette;
    if (!id || appearance.isBuiltinPalette(id)) {
      throw new Error('Сначала сохраните свою палитру');
    }
    const theme = themeStore.get(id);
    if (!theme) {
      throw new Error('Палитра не найдена');
    }
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(parent, {
      title: 'Экспорт палитры',
      defaultPath: `${theme.id}.json`,
      filters: [{ name: 'Палитра Cerberus', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    themeStore.exportFile(theme.id, result.filePath);
    return result.filePath;
  });

  handle('browser:set-icon-pack', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    return setIconPack(assertString(data.id, 'Набор иконок', 48));
  });

  handle('browser:icon-pack-list', (event) => {
    controllerSender(event);
    return themeStore.listIconPacks();
  });

  handle('browser:icon-pack-save', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    return saveCustomIconPack(assertObject(data.pack));
  });

  handle('browser:icon-pack-delete', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    return deleteCustomIconPack(assertString(data.id, 'Набор иконок', 48));
  });

  handle('browser:icon-pack-import', async (event) => {
    controllerSender(event);
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(parent, {
      title: 'Импорт набора иконок',
      properties: ['openFile'],
      filters: [{ name: 'Набор иконок Cerberus', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) {
      return null;
    }
    const pack = themeStore.importIconPack(result.filePaths[0]);
    setIconPack(pack.id);
    return pack;
  });

  handle('browser:icon-pack-export', async (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    const id = data.id ? assertString(data.id, 'Набор иконок', 48) : appStore.settings.iconPack;
    const pack = themeStore.iconPackForExport(id);
    if (!pack) {
      throw new Error('Набор иконок не найден');
    }
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(parent, {
      title: 'Экспорт набора иконок',
      defaultPath: `${pack.id}.json`,
      filters: [{ name: 'Набор иконок Cerberus', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    themeStore.exportIconPack(pack.id, result.filePath);
    return result.filePath;
  });

  handle('browser:set-search-engine', (event, payload) => {
    controllerSender(event);
    const data = assertObject(payload);
    if (typeof data.engine !== 'string' || !catalog.SEARCH_ENGINES[data.engine]) {
      throw new Error('Неизвестная поисковая система');
    }
    setSearchEngine(data.engine);
    return appStore.settings.searchEngine;
  });

  handle('browser:set-freeze-settings', (event, payload) => {
    controllerSender(event);
    return setFreezeSettings(assertObject(payload));
  });

  handle('browser:open-data-folder', (event) => {
    controllerSender(event);
    shell.openPath(dataDir);
    return true;
  });

  handle('browser:open-profile-folder', (event) => {
    const controller = controllerSender(event);
    shell.openPath(profileDir(dataDir, controller.profile.id));
    return true;
  });
}

module.exports = {
  registerIpc,
};
