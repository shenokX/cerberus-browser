'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  dialog,
  nativeTheme,
  session,
  shell,
  webContents,
} = require('electron');

const { AdblockService } = require('./adblock');
const { readJson } = require('./atomic');
const { BrowserWindowController } = require('./browser-window');
const { burnProfileData, burnProfileOnClose } = require('./burn');
const { attachCookiePolicy } = require('./cookies');
const { DownloadManager } = require('./downloads');
const { createDefaultBrowserService, normalizeHttpUrl, parseLaunchUrl } = require('./default-browser');
const { createPrivateRuntime } = require('./ephemeral');
const { createStartupService } = require('./startup');
const { ExtensionManager } = require('./extensions');
const { registerIpc } = require('./ipc');
const { initLogger, logEvent } = require('./logger');
const { ManagerWindow } = require('./manager-window');
const { buildApplicationMenu } = require('./menu');
const { PasswordVault } = require('./passwords');
const { attachPermissionHandlers } = require('./permissions');
const {
  cancelPendingDataLocationChange,
  configuredDataDirMissing,
  migratePendingDataLocation,
  prepareDataLocationChange,
  resolveDataLocation,
  validateDataLocationTarget,
} = require('./data-location');
const {
  ensureDataDirs,
  migrateLegacyDataDir,
  partitionFor,
  profileDir,
  profileFile,
} = require('./paths');
const {
  AppStore,
  BookmarkStore,
  HistoryStore,
  ProfileStore,
  SessionStore,
} = require('./store');
const { applyThemeSource } = require('./theme');
const themeStore = require('./theme-store');
const appearance = require('../shared/appearance');
const catalog = require('../shared/catalog');

const pkg = require('../../package.json');

let dataDir = '';
let dataLocation = null;
let dataLocationMigration = null;
let dataLocationError = null;
let dataLocationMissing = false;
let legacyMigration = null;

const allowMultiInstance =
  process.env.CERBERUS_ALLOW_MULTI === '1' || process.env.KEDR_ALLOW_MULTI === '1';

app.setName('Cerberus');
app.setAppUserModelId('ru.shenok.cerberus');
const hasLock = allowMultiInstance || app.requestSingleInstanceLock();

let appStore = null;
let profileStore = null;
let adblockService = null;
let downloadManager = null;
let extensionManager = null;
let passwordVault = null;
let managerWindow = null;
let defaultBrowserService = null;
let startupService = null;
let pendingLink = null;
let lastController = null;
let quitting = false;
let starting = false;
let startError = null;
let handlingProcessError = false;

const runtimes = new Map();

function initializeDataLocation() {
  const testMode = process.env.CERBERUS_TEST === '1' || process.env.KEDR_TEST === '1';
  const allowTestMigration = process.env.CERBERUS_TEST_DATA_LOCATION === '1';
  dataLocation = resolveDataLocation();
  dataDir = dataLocation.dataDir;
  if (dataLocation.configurable && dataLocation.pending && (!testMode || allowTestMigration)) {
    try {
      dataLocationMigration = migratePendingDataLocation({
        dataDir,
        config: dataLocation,
        configPath: dataLocation.configPath,
      });
      if (dataLocationMigration && dataLocationMigration.dataDir) {
        dataDir = dataLocationMigration.dataDir;
        dataLocation = { ...dataLocation, dataDir, pending: null };
      }
      if (dataLocationMigration && dataLocationMigration.configError) {
        dataLocationError = `Не удалось сохранить настройку папки данных: ${dataLocationMigration.configError}`;
        console.error('[cerberus]', dataLocationError);
      }
      if (dataLocationMigration) {
        console.log(
          '[cerberus] папка данных перенесена:',
          dataLocationMigration.from,
          '->',
          dataLocationMigration.to,
          'файлов:',
          dataLocationMigration.files,
        );
        for (const warning of dataLocationMigration.warnings || []) {
          console.warn('[cerberus]', warning);
        }
      }
    } catch (error) {
      dataLocationError = error.message;
      console.error('[cerberus] не удалось перенести папку данных:', error.message);
    }
  }
  if (configuredDataDirMissing(dataLocation)) {
    dataLocationMissing = true;
    dataLocationError =
      `Папка данных не найдена: ${dataDir}. ` +
      'Проверьте, подключён ли диск, или верните папку на место. ' +
      'Настройка расположения данных сохранена без изменений.';
    console.error('[cerberus]', dataLocationError);
    return;
  }
  if (dataLocation.source !== 'config') {
    try {
      legacyMigration = migrateLegacyDataDir(dataDir);
      if (legacyMigration) {
        console.log(
          '[cerberus] данные Kedr перенесены:',
          legacyMigration.profiles,
          'профилей,',
          legacyMigration.bookmarks,
          'закладок,',
          legacyMigration.history,
          'записей истории',
        );
      }
    } catch (error) {
      console.error('[cerberus] не удалось перенести данные Kedr:', error.message);
    }
  }
  app.setPath('userData', dataDir);
  app.enableSandbox();
  ensureDataDirs(dataDir);
}

function cleanupTrash() {
  const trash = path.join(dataDir, 'trash');
  if (!fs.existsSync(trash)) {
    return;
  }
  for (const entry of fs.readdirSync(trash, { withFileTypes: true })) {
    try {
      fs.rmSync(path.join(trash, entry.name), {
        recursive: true,
        force: true,
        maxRetries: 2,
        retryDelay: 80,
      });
    } catch {
      // Каталог может быть занят. Повторим при следующем запуске.
    }
  }
}

function buildManagerState() {
  const win = managerWindow?.win;
  const adblockInfo = adblockService
    ? adblockService.status()
    : {
        available: false,
        engine: 'Ghostery Adblocker',
        version: '',
        networkRules: 0,
        cosmeticRules: 0,
        error: 'Движок блокировки не инициализирован',
      };
  return {
    profiles: profileStore.list().map((profile) => {
      const runtime = runtimes.get(profile.id);
      const savedSession = readJson(profileFile(dataDir, profile.id, 'session.json'), null);
      const savedWindows = Array.isArray(savedSession?.windows) ? savedSession.windows : [];
      const savedTabs = savedWindows.reduce(
        (total, window) => total + (Array.isArray(window.tabs) ? window.tabs.length : 0),
        0,
      );
      return {
        id: profile.id,
        name: profile.name,
        color: profile.color,
        icon: profile.icon,
        type: profile.type,
        sharedPasswords: profile.sharedPasswords !== false,
        fireproofSites: [...(profile.fireproofSites || [])],
        adblockExceptions: [...(profile.adblockExceptions || [])],
        adblockExceptionsCount: (profile.adblockExceptions || []).length,
        burnPending: Boolean(profile.burnPending),
        frozen: Boolean(profile.frozen),
        frozenAt: profile.frozenAt || null,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
        lastOpenedAt: profile.lastOpenedAt,
        openWindows: runtime ? runtime.controllers.size : 0,
        savedWindows: savedWindows.length,
        savedTabs,
        extensionsCount: profile.extensions.filter((item) => item.enabled).length,
        extensionsErrorCount: profile.extensions.filter((item) => item.error).length,
        blockThirdPartyCookies: profile.blockThirdPartyCookies,
      };
    }),
    settings: {
      theme: appStore.settings.theme,
      accent: appStore.settings.accent,
      palette: appStore.settings.palette,
      iconPack: appStore.settings.iconPack,
      iconScale: appStore.settings.iconScale,
      animations: appStore.settings.animations !== false,
      tabIcons: appStore.settings.tabIcons !== false,
      searchEngine: appStore.settings.searchEngine,
      firstRunCompleted: appStore.settings.firstRunCompleted,
      keepProfilePickerOpen: appStore.settings.keepProfilePickerOpen !== false,
      externalLinkMode: appStore.settings.externalLinkMode === 'recent' ? 'recent' : 'ask',
      bookmarksBar: Boolean(appStore.settings.bookmarksBar),
      tabFreezeMinutes: appStore.settings.tabFreezeMinutes,
      freezePinnedTabs: Boolean(appStore.settings.freezePinnedTabs),
      freezeWhitelist: [...(appStore.settings.freezeWhitelist || [])],
      customTheme: appStore.settings.customTheme,
      startup: startupService
        ? startupService.status()
        : {
            name: 'Cerberus',
            available: false,
            registered: false,
            enabled: false,
            reason: 'unsupported',
          },
      adblock: {
        enabled: appStore.settings.adblockEnabled !== false,
        ...adblockInfo,
        exceptionsByProfile: profileStore
          .list()
          .filter((profile) => (profile.adblockExceptions || []).length > 0)
          .map((profile) => ({
            id: profile.id,
            name: profile.name,
            exceptions: [...(profile.adblockExceptions || [])],
          })),
      },
    },
    palettes: themeStore.palettes(),
    themes: themeStore.list(),
    iconPacks: themeStore.listIconPacks(),
    iconPackData: themeStore.activeIconPack(appStore.settings),
    baseThemes: themeStore.baseThemes(),
    tokens: themeStore.tokensFor(
      appStore.settings,
      themeStore.effectiveDark(appStore.settings, nativeTheme.shouldUseDarkColors),
    ),
    migration: legacyMigration,
    pendingLink,
    versions: {
      app: pkg.version,
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      node: process.versions.node,
      v8: process.versions.v8,
    },
    dataDir,
    dataLocation: {
      configurable: Boolean(dataLocation && dataLocation.configurable),
      source: dataLocation ? dataLocation.source : 'override',
      configPath: dataLocation ? dataLocation.configPath : null,
      migration: dataLocationMigration
        ? {
            from: dataLocationMigration.from,
            to: dataLocationMigration.to,
            files: dataLocationMigration.files,
            profiles: dataLocationMigration.profiles,
            recovered: Boolean(dataLocationMigration.recovered),
          }
        : null,
      error: dataLocationError,
    },
    dark: themeStore.effectiveDark(appStore.settings, nativeTheme.shouldUseDarkColors),
    maximized: Boolean(win && !win.isDestroyed() && win.isMaximized()),
    runningProfileIds: [...runtimes.values()]
      .filter((runtime) => runtime.controllers.size > 0)
      .map((runtime) => runtime.profileId),
  };
}

function broadcastManager() {
  if (managerWindow) {
    managerWindow.pushState();
  }
}

function broadcastBrowserProfile(profileId) {
  const runtime = runtimes.get(profileId);
  if (!runtime) {
    return;
  }
  for (const controller of runtime.controllers.values()) {
    controller.pushState();
  }
}

function broadcastAll() {
  for (const runtime of runtimes.values()) {
    for (const controller of runtime.controllers.values()) {
      controller.pushState();
    }
  }
}

function refreshProfileEverywhere(profileId) {
  const runtime = runtimes.get(profileId);
  if (!runtime) {
    return;
  }
  for (const controller of runtime.controllers.values()) {
    controller.refreshProfile();
  }
}

function refreshAdblockEverywhere(profileId = null) {
  for (const runtime of runtimes.values()) {
    if (profileId && runtime.profileId !== profileId) {
      continue;
    }
    const profileChanged = runtime.profileId === profileId;
    for (const controller of runtime.controllers.values()) {
      controller.refreshAdblock(profileChanged);
    }
  }
  broadcastManager();
}

function setBookmarksBar(value) {
  appStore.update({ bookmarksBar: Boolean(value) });
  for (const runtime of runtimes.values()) {
    for (const controller of runtime.controllers.values()) {
      controller.layout();
      controller.pushState(true);
    }
  }
  broadcastManager();
  return appStore.settings.bookmarksBar;
}

function setExternalLinkMode(mode) {
  if (!['ask', 'recent'].includes(mode)) {
    throw new Error('Неизвестный режим открытия ссылок');
  }
  appStore.update({ externalLinkMode: mode });
  broadcastManager();
  return appStore.settings.externalLinkMode;
}

function consumePendingLink(runtime) {
  if (!pendingLink) {
    return;
  }
  const controllers = [...runtime.controllers.values()].filter(
    (controller) => controller.win && !controller.win.isDestroyed(),
  );
  const controller =
    controllers.find((item) => item.win.isFocused()) || controllers[controllers.length - 1];
  if (!controller) {
    return;
  }
  const url = pendingLink;
  pendingLink = null;
  controller.addTab({ url, activate: true });
  controller.focus();
  broadcastManager();
}

function handleExternalLink(rawUrl) {
  const url = normalizeHttpUrl(rawUrl);
  if (!url) {
    return false;
  }
  pendingLink = url;
  const profiles = profileStore.list();
  if (profiles.length === 0) {
    broadcastManager();
    showManager();
    return true;
  }
  if (profiles.length === 1 || appStore.settings.externalLinkMode === 'recent') {
    openProfile(profiles[0].id).catch(reportError);
  } else {
    broadcastManager();
    showManager();
  }
  return true;
}

function clearPendingLink() {
  pendingLink = null;
  broadcastManager();
  return true;
}

function getRuntime(profileId) {
  profileStore.get(profileId);
  if (!runtimes.has(profileId)) {
    const profileSession = session.fromPartition(partitionFor(profileId));
    const runtime = {
      profileId,
      profileStore,
      session: profileSession,
      sessionStore: new SessionStore(dataDir, profileId),
      historyStore: new HistoryStore(dataDir, profileId),
      bookmarkStore: new BookmarkStore(dataDir, profileId),
      controllers: new Map(),
      opening: null,
      closingProfile: false,
    };
    runtimes.set(profileId, runtime);
    attachPermissionHandlers(profileSession, {
      getProfile: () => profileStore.get(profileId),
      onProfileChanged: (patch) => {
        profileStore.update(profileId, patch);
        refreshProfileEverywhere(profileId);
        broadcastManager();
      },
    });
    attachCookiePolicy(profileSession, {
      getProfile: () => profileStore.get(profileId),
    });
    if (adblockService) {
      adblockService.attachSession(profileSession, {
        getProfile: () => profileStore.get(profileId),
        getPageUrl: adblockPageUrl,
        onBlocked: noteAdblockBlocked,
      });
    }
    downloadManager.attach(profileSession, profileId);
    logEvent('profile-session-created', { profileId });
  }
  return runtimes.get(profileId);
}

function getControllerForWebContents(webContents) {
  for (const runtime of runtimes.values()) {
    for (const controller of runtime.controllers.values()) {
      if (
        controller.win &&
        !controller.win.isDestroyed() &&
        controller.win.webContents === webContents
      ) {
        return controller;
      }
      for (const tab of controller.tabs.values()) {
        if (
          tab.view &&
          !tab.view.webContents.isDestroyed() &&
          tab.view.webContents === webContents
        ) {
          return controller;
        }
      }
    }
  }
  return null;
}

function adblockPageUrl(details) {
  if (details.resourceType === 'mainFrame') {
    return details.url;
  }
  if (Number.isInteger(details.webContentsId) && details.webContentsId >= 0) {
    const contents = webContents.fromId(details.webContentsId);
    if (contents && !contents.isDestroyed()) {
      const current = contents.getURL();
      if (current) {
        return current;
      }
    }
  }
  return details.referrer || details.url;
}

function noteAdblockBlocked(details) {
  if (!Number.isInteger(details.webContentsId) || details.webContentsId < 0) {
    return;
  }
  const contents = webContents.fromId(details.webContentsId);
  if (!contents || contents.isDestroyed()) {
    return;
  }
  const controller = getControllerForWebContents(contents);
  if (!controller) {
    return;
  }
  for (const tab of controller.tabs.values()) {
    if (tab.view && tab.view.webContents === contents) {
      tab.adblockBlocked = (tab.adblockBlocked || 0) + 1;
      controller.schedulePush();
      return;
    }
  }
}

function totalControllers() {
  let total = 0;
  for (const runtime of runtimes.values()) {
    total += runtime.controllers.size;
  }
  return total;
}

function managerVisible() {
  return Boolean(managerWindow && managerWindow.isVisible());
}

function focusedController() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused) {
    const controller = getControllerForWebContents(focused.webContents);
    if (controller) {
      return controller;
    }
  }
  return lastController;
}

function showBox(owner, options) {
  if (owner && !owner.isDestroyed()) {
    return dialog.showMessageBox(owner, options);
  }
  return dialog.showMessageBox(options);
}

async function confirmDownloads(profileId, owner) {
  const count = profileId
    ? downloadManager.activeForProfile(profileId).length
    : downloadManager.activeCount();
  if (count === 0) {
    return true;
  }
  const result = await showBox(owner, {
    type: 'warning',
    title: 'Незавершённые загрузки',
    message:
      count === 1
        ? 'Есть одна незавершённая загрузка'
        : `Есть незавершённые загрузки: ${count}`,
    detail:
      'Можно подождать завершения или прервать загрузки и закрыть. Прерванные загрузки останутся в списке с ошибкой.',
    buttons: ['Подождать', 'Прервать загрузки и закрыть'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (result.response !== 1) {
    return false;
  }
  if (profileId) {
    downloadManager.cancelProfile(profileId);
  } else {
    downloadManager.cancelAll();
  }
  return true;
}

function showManager() {
  if (quitting) {
    return;
  }
  if (!managerWindow) {
    managerWindow = new ManagerWindow({
      appStore,
      dataDir,
      getState: buildManagerState,
      onClosed: () => {
        managerWindow = null;
        maybeQuitIfIdle();
      },
    });
  }
  managerWindow.show();
}

function hideManager() {
  if (managerWindow) {
    managerWindow.hide();
  }
}

function hideManagerAfterOpen() {
  if (appStore.settings.keepProfilePickerOpen === false) {
    hideManager();
  }
}

function maybeQuitIfIdle() {
  if (quitting || starting) {
    return;
  }
  if (totalControllers() > 0 || managerVisible()) {
    return;
  }
  requestQuit({ skipDownloads: false });
}

function createController(runtime, windowState) {
  const controller = new BrowserWindowController({
    profile: runtime.profile || profileStore.get(runtime.profileId),
    runtime,
    appStore,
    dataDir,
    extensionManager,
    downloadManager,
    passwordVault,
    adblockService,
    windowState,
    onChange: () => broadcastManager(),
    onGlobalAdblockChange: (profileId) => refreshAdblockEverywhere(profileId || null),
    onClosed: (closed) => handleBrowserClosed(closed),
    onOpenManager: () => showManager(),
    onBookmarksBarChange: () => {
      for (const runtime of runtimes.values()) {
        for (const controller of runtime.controllers.values()) {
          controller.layout();
          controller.pushState(true);
        }
      }
      broadcastManager();
    },
    onNewWindow: () => {
      if (runtime.ephemeral) {
        openPrivateWindow();
        return;
      }
      openProfile(runtime.profileId, { newWindow: true }).catch(reportError);
    },
    onOpenInProfile: (profileId, url) => {
      openProfile(profileId)
        .then(() => {
          const targetRuntime = runtimes.get(profileId);
          if (!targetRuntime) {
            return;
          }
          const controllers = [...targetRuntime.controllers.values()].filter(
            (controller) => controller.win && !controller.win.isDestroyed(),
          );
          const target =
            controllers.find((controller) => controller.win.isFocused()) || controllers[0];
          if (!target) {
            return;
          }
          target.addTab({ url, activate: true });
          target.focus();
        })
        .catch(reportError);
    },
    onCloseProfile: () => {
      if (runtime.ephemeral) {
        if (controller.win && !controller.win.isDestroyed()) {
          controller.win.close();
        }
        return;
      }
      closeProfile(runtime.profileId).catch(reportError);
    },
    onQuit: () => {
      requestQuit();
    },
    onRequestClose: (closing) => requestWindowClose(closing),
  });
  lastController = controller;
  return controller;
}

function requestWindowClose(controller) {
  if (quitting || controller.runtime.closingProfile) {
    return false;
  }
  if (totalControllers() > 1 || managerVisible()) {
    return false;
  }
  if (!downloadManager.hasActiveDownloads()) {
    return false;
  }
  void (async () => {
    const confirmed = await confirmDownloads(null, controller.win);
    if (confirmed && !controller.closed && controller.win && !controller.win.isDestroyed()) {
      controller.allowClose = true;
      controller.win.close();
    }
  })();
  return true;
}

function focusRuntime(runtime) {
  const lastId = runtime.sessionStore.data.lastActiveWindowId;
  const controller =
    runtime.controllers.get(lastId) || [...runtime.controllers.values()].pop();
  if (controller) {
    controller.focus();
    lastController = controller;
  }
}

async function prepareBurnRuntime(profileId, runtime) {
  if (runtime.controllers.size > 0) {
    return;
  }
  if (runtime.burning) {
    await runtime.burning.catch(() => {});
  }
  let profile = profileStore.get(profileId);
  if (profile.type !== 'burn') {
    return;
  }
  if (profile.burnPending) {
    await burnProfileData({
      runtime,
      profile,
      downloadManager,
      since: null,
      resetSession: true,
    });
    profile = profileStore.update(profileId, { burnPending: false });
    logEvent('burn-pending-cleared', { profileId });
  }
  profileStore.update(profileId, { burnPending: true });
}

async function openProfile(profileId, options = {}) {
  if (quitting) {
    throw new Error('Приложение завершается');
  }
  const profile = profileStore.get(profileId);
  const runtime = getRuntime(profileId);

  if (options.newWindow) {
    if (runtime.opening) {
      await runtime.opening.catch(() => {});
    }
    await prepareBurnRuntime(profileId, runtime);
    profileStore.markOpened(profileId);
    createController(runtime, null);
    consumePendingLink(runtime);
    hideManagerAfterOpen();
    broadcastManager();
    logEvent('profile-new-window', { profileId, name: profile.name });
    return;
  }

  if (runtime.controllers.size > 0) {
    focusRuntime(runtime);
    consumePendingLink(runtime);
    hideManagerAfterOpen();
    broadcastManager();
    return;
  }

  if (runtime.opening) {
    return runtime.opening;
  }

  runtime.opening = (async () => {
    await prepareBurnRuntime(profileId, runtime);
    const sessionData = runtime.sessionStore.data;
    if (sessionData.cleanExit === false && sessionData.windows.length > 0) {
      const recovery = runtime.sessionStore.saveRecoveryCopy();
      logEvent('session-recovery-offered', {
        profileId,
        recovery,
        windows: sessionData.windows.length,
      });
      const result = await showBox(managerWindow ? managerWindow.win : null, {
        type: 'warning',
        title: 'Восстановление сессии',
        message: `Профиль «${profile.name}» был закрыт неправильно`,
        detail:
          'Можно восстановить окна, вкладки и группы или начать с новой вкладки. Копия сессии сохранена в каталоге recovery.',
        buttons: ['Восстановить сессию', 'Начать с новой вкладки'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (result.response !== 0) {
        runtime.sessionStore.reset();
      }
    }

    await extensionManager.ensureProfileExtensions(profileId);
    runtime.sessionStore.data.cleanExit = false;
    runtime.sessionStore.scheduleSave(false);
    profileStore.markOpened(profileId);

    const windows = Array.isArray(runtime.sessionStore.data.windows)
      ? runtime.sessionStore.data.windows
      : [];
    if (windows.length === 0) {
      createController(runtime, null);
    } else {
      for (const state of windows) {
        createController(runtime, state);
      }
      focusRuntime(runtime);
    }
    consumePendingLink(runtime);
    hideManagerAfterOpen();
    broadcastManager();
    logEvent('profile-opened', {
      profileId,
      name: profile.name,
      windows: runtime.controllers.size,
    });
  })();

  try {
    await runtime.opening;
  } finally {
    runtime.opening = null;
  }
}

function openPrivateWindow() {
  if (quitting) {
    return;
  }
  const id = `private-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const profile = {
    id,
    name: 'Приватное окно',
    color: 'gray',
    icon: 'privacy',
    type: 'normal',
    sharedPasswords: false,
    fireproofSites: [],
    fireproofPromptDismissed: true,
    burnPending: false,
    frozen: false,
    frozenAt: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    permissions: {
      camera: 'ask',
      microphone: 'ask',
      geolocation: 'ask',
      notifications: 'ask',
    },
    permissionDecisions: {},
    blockThirdPartyCookies: true,
    adblockExceptions: [],
    extensions: [],
  };
  const profileSession = session.fromPartition(`cerberus-private-${id}`, { cache: false });
  attachPermissionHandlers(profileSession, {
    getProfile: () => profile,
    onProfileChanged: () => {},
  });
  attachCookiePolicy(profileSession, {
    getProfile: () => profile,
  });
  if (adblockService) {
    adblockService.attachSession(profileSession, {
      getProfile: () => profile,
      getPageUrl: adblockPageUrl,
      onBlocked: noteAdblockBlocked,
    });
  }
  const runtime = createPrivateRuntime({ profileId: id, profile, session: profileSession });
  runtimes.set(id, runtime);
  const controller = createController(runtime, null);
  controller.win.setTitle('Приватное окно - Cerberus');
  logEvent('private-window-opened');
  broadcastManager();
}

function handleBrowserClosed(controller) {
  const runtime = controller.runtime;
  if (runtime.ephemeral) {
    if (runtime.controllers.size === 0) {
      runtimes.delete(runtime.profileId);
      runtime.session.clearStorageData().catch(() => {});
      runtime.session.clearCache().catch(() => {});
      logEvent('private-window-closed');
    }
    broadcastManager();
    maybeQuitIfIdle();
    return;
  }
  if (runtime.closingProfile || quitting) {
    broadcastManager();
    return;
  }
  if (runtime.controllers.size === 0) {
    runtime.sessionStore.flush(true);
    runtime.historyStore.flush();
    downloadManager.flushProfile(runtime.profileId);
    logEvent('profile-windows-closed', { profileId: runtime.profileId });
    const profile = profileStore.get(runtime.profileId);
    if (profile.type === 'burn') {
      burnProfileOnClose({
        runtime,
        profile,
        profileStore,
        downloadManager,
      }).catch((error) => {
        logEvent('burn-on-close-error', {
          profileId: runtime.profileId,
          error: error.message,
        });
      });
    } else {
      profileStore.markFrozen(runtime.profileId);
      logEvent('profile-frozen', { profileId: runtime.profileId });
    }
  }
  broadcastManager();
  maybeQuitIfIdle();
}

async function closeProfile(profileId, options = {}) {
  const runtime = runtimes.get(profileId);
  if (!runtime || runtime.controllers.size === 0) {
    const profile = profileStore.get(profileId);
    if (profile.type === 'normal' && profile.frozen !== true) {
      profileStore.markFrozen(profileId);
    }
    if (options.showManagerAfter !== false) {
      showManager();
    }
    broadcastManager();
    return true;
  }
  const confirmed = await confirmDownloads(profileId, managerWindow ? managerWindow.win : null);
  if (!confirmed) {
    return false;
  }
  runtime.closingProfile = true;
  try {
    for (const controller of [...runtime.controllers.values()]) {
      controller.closeForProfile();
    }
    runtime.sessionStore.flush(true);
    runtime.historyStore.flush();
    downloadManager.flushProfile(profileId);
    const profile = profileStore.get(profileId);
    if (profile.type === 'burn') {
      try {
        await burnProfileOnClose({
          runtime,
          profile,
          profileStore,
          downloadManager,
        });
      } catch (error) {
        logEvent('burn-on-close-error', { profileId, error: error.message });
      }
      profileStore.update(profileId, { frozen: false });
    } else {
      profileStore.markFrozen(profileId);
      logEvent('profile-frozen', {
        profileId,
        windows: runtime.sessionStore.data.windows.length,
      });
    }
    logEvent('profile-closed', { profileId });
  } finally {
    runtime.closingProfile = false;
  }
  broadcastManager();
  if (options.showManagerAfter !== false) {
    showManager();
  } else {
    maybeQuitIfIdle();
  }
  return true;
}

async function deleteProfile(profileId) {
  const profile = profileStore.get(profileId);
  const runtime = runtimes.get(profileId);
  if (runtime && runtime.controllers.size > 0) {
    const closed = await closeProfile(profileId, { showManagerAfter: false });
    if (!closed) {
      return false;
    }
  }
  if (runtime) {
    try {
      await runtime.session.clearStorageData();
      await runtime.session.clearCache();
      await runtime.session.clearAuthCache();
    } catch (error) {
      logEvent('profile-data-clear-error', { profileId, error: error.message });
    }
  }
  profileStore.remove(profileId);
  runtimes.delete(profileId);
  downloadManager.forgetProfile(profileId);
  if (lastController && lastController.profile.id === profileId) {
    lastController = null;
  }
  logEvent('profile-deleted', { profileId, name: profile.name });
  broadcastManager();
  showManager();
  return true;
}

async function requestQuit(options = {}) {
  if (quitting) {
    return true;
  }
  if (!options.skipDownloads) {
    const confirmed = await confirmDownloads(null, managerWindow ? managerWindow.win : null);
    if (!confirmed) {
      return false;
    }
  }
  quitting = true;
  logEvent('quit-requested');
  for (const runtime of runtimes.values()) {
    if (runtime.ephemeral) {
      continue;
    }
    const profile = profileStore.get(runtime.profileId);
    if (profile.type !== 'burn') {
      continue;
    }
    try {
      await burnProfileData({
        runtime,
        profile,
        downloadManager,
        since: null,
        resetSession: true,
      });
      profileStore.update(profile.id, { burnPending: false, frozen: false });
    } catch (error) {
      logEvent('burn-on-quit-error', {
        profileId: runtime.profileId,
        error: error.message,
      });
    }
  }
  for (const runtime of runtimes.values()) {
    runtime.closingProfile = true;
    for (const controller of [...runtime.controllers.values()]) {
      controller.prepareQuit();
    }
    try {
      runtime.sessionStore.flush(true);
      runtime.historyStore.flush();
      runtime.session.flushStorageData();
      if (!runtime.ephemeral) {
        const profile = profileStore.get(runtime.profileId);
        if (profile.type === 'normal') {
          profileStore.markFrozen(runtime.profileId);
        }
      }
    } catch (error) {
      logEvent('quit-flush-error', { profileId: runtime.profileId, error: error.message });
    }
  }
  try {
    downloadManager.flushAll();
  } catch (error) {
    logEvent('quit-downloads-error', { error: error.message });
  }
  if (managerWindow) {
    managerWindow.destroy();
    managerWindow = null;
  }
  if (options.relaunch) {
    app.relaunch();
  }
  app.quit();
  return true;
}

function refreshTheme() {
  if (managerWindow) {
    managerWindow.applyTheme();
  }
  for (const runtime of runtimes.values()) {
    for (const controller of runtime.controllers.values()) {
      controller.applyTheme();
    }
  }
}

function setTheme(theme) {
  appStore.update({ theme });
  applyThemeSource(theme);
  refreshTheme();
}

function setPalette(id) {
  const value = String(id || '')
    .trim()
    .toLowerCase();
  if (!value) {
    appStore.update({ palette: 'cerberus', customTheme: '' });
    refreshTheme();
    return appStore.settings.palette;
  }
  if (!appearance.PALETTE_ID_PATTERN.test(value)) {
    throw new Error('Неизвестная палитра');
  }
  const builtin = appearance.isBuiltinPalette(value);
  if (!builtin && !themeStore.get(value)) {
    throw new Error('Палитра не найдена');
  }
  appStore.update({ palette: value, customTheme: builtin ? '' : value });
  refreshTheme();
  return appStore.settings.palette;
}

function setCustomTheme(id) {
  return setPalette(id);
}

function saveCustomTheme(theme) {
  const saved = themeStore.save(theme);
  appStore.update({ palette: saved.id, customTheme: saved.id });
  refreshTheme();
  return saved;
}

function deleteCustomTheme(id) {
  const value = String(id || '').trim();
  themeStore.remove(value);
  if (appStore.settings.palette === value) {
    appStore.update({ palette: 'cerberus', customTheme: '' });
  }
  refreshTheme();
  return true;
}

function setIconPack(id) {
  const value = String(id || '')
    .trim()
    .toLowerCase();
  if (!appearance.PALETTE_ID_PATTERN.test(value)) {
    throw new Error('Неизвестный набор иконок');
  }
  if (!appearance.isBuiltinIconPack(value) && !themeStore.getIconPack(value)) {
    throw new Error('Набор иконок не найден');
  }
  appStore.update({ iconPack: value });
  refreshTheme();
  return appStore.settings.iconPack;
}

function saveCustomIconPack(pack) {
  const saved = themeStore.saveIconPack(pack);
  appStore.update({ iconPack: saved.id });
  refreshTheme();
  return saved;
}

function deleteCustomIconPack(id) {
  const value = String(id || '').trim();
  themeStore.removeIconPack(value);
  if (appStore.settings.iconPack === value) {
    appStore.update({ iconPack: 'line' });
  }
  refreshTheme();
  return true;
}

function setAppearance(patch) {
  if (patch.resetAppearance) {
    appStore.update({
      palette: 'cerberus',
      customTheme: '',
      iconPack: 'line',
      iconScale: 'normal',
      animations: true,
      tabIcons: true,
      theme: 'system',
      accent: 'auto',
    });
    applyThemeSource('system');
    refreshTheme();
    return appStore.settings;
  }
  const next = {};
  if (patch.palette !== undefined) {
    const value = String(patch.palette || '')
      .trim()
      .toLowerCase();
    if (!appearance.PALETTE_ID_PATTERN.test(value)) {
      throw new Error('Неизвестная палитра');
    }
    if (!appearance.isBuiltinPalette(value) && !themeStore.get(value)) {
      throw new Error('Палитра не найдена');
    }
    next.palette = value;
    next.customTheme = appearance.isBuiltinPalette(value) ? '' : value;
  }
  if (patch.iconPack !== undefined) {
    const value = String(patch.iconPack || '')
      .trim()
      .toLowerCase();
    if (!appearance.PALETTE_ID_PATTERN.test(value)) {
      throw new Error('Неизвестный набор иконок');
    }
    if (!appearance.isBuiltinIconPack(value) && !themeStore.getIconPack(value)) {
      throw new Error('Набор иконок не найден');
    }
    next.iconPack = value;
  }
  if (patch.accent !== undefined) {
    if (!catalog.UI_ACCENTS.some((item) => item.id === patch.accent)) {
      throw new Error('Неизвестная палитра');
    }
    next.accent = patch.accent;
    if (patch.palette === undefined) {
      next.palette = appearance.paletteForAccent(patch.accent);
      next.customTheme = '';
    }
  }
  if (patch.iconScale !== undefined) {
    if (!catalog.UI_ICON_SCALES.some((item) => item.id === patch.iconScale)) {
      throw new Error('Неизвестный размер иконок');
    }
    next.iconScale = patch.iconScale;
  }
  if (patch.animations !== undefined) {
    next.animations = Boolean(patch.animations);
  }
  if (patch.tabIcons !== undefined) {
    next.tabIcons = Boolean(patch.tabIcons);
  }
  if (Object.keys(next).length === 0) {
    return appStore.settings;
  }
  appStore.update(next);
  refreshTheme();
  return appStore.settings;
}

function normalizeFreezeHost(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) {
    return null;
  }
  let host = raw;
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
    host = parsed.hostname;
  } catch {
    throw new Error(`Некорректный адрес сайта: ${raw.slice(0, 80)}`);
  }
  host = host.replace(/^www\./, '').replace(/^\*\./, '');
  if (!host || !/^[a-z0-9.-]+$/.test(host)) {
    throw new Error(`Некорректный адрес сайта: ${raw.slice(0, 80)}`);
  }
  return host;
}

function setFreezeSettings(patch) {
  const next = {};
  if (patch.tabFreezeMinutes !== undefined) {
    const minutes = Number(patch.tabFreezeMinutes);
    if (!Number.isInteger(minutes) || minutes < -1 || minutes > 1440) {
      throw new Error('Некорректный интервал заморозки');
    }
    next.tabFreezeMinutes = minutes;
  }
  if (patch.freezePinnedTabs !== undefined) {
    next.freezePinnedTabs = Boolean(patch.freezePinnedTabs);
  }
  if (patch.freezeWhitelist !== undefined) {
    if (!Array.isArray(patch.freezeWhitelist) || patch.freezeWhitelist.length > 200) {
      throw new Error('Некорректный список сайтов');
    }
    const hosts = [];
    for (const value of patch.freezeWhitelist) {
      const host = normalizeFreezeHost(value);
      if (host && !hosts.includes(host)) {
        hosts.push(host);
      }
      if (hosts.length >= 100) {
        break;
      }
    }
    next.freezeWhitelist = hosts;
  }
  if (Object.keys(next).length === 0) {
    return appStore.settings;
  }
  appStore.update(next);
  for (const runtime of runtimes.values()) {
    for (const controller of runtime.controllers.values()) {
      controller.pushState();
    }
  }
  broadcastManager();
  return appStore.settings;
}

function setSearchEngine(engine) {
  appStore.update({ searchEngine: engine });
  for (const runtime of runtimes.values()) {
    for (const controller of runtime.controllers.values()) {
      controller.pushState();
    }
  }
  broadcastManager();
}

function reportError(error) {
  const message = error && error.message ? error.message : String(error);
  console.error('[cerberus]', message);
  logEvent('error', { message });
  if (managerWindow && managerWindow.win && !managerWindow.win.isDestroyed()) {
    managerWindow.win.webContents.send('manager:toast', { message, type: 'error' });
  }
}

function cliProfileId() {
  const args = process.argv.slice(1);
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--profile' && args[index + 1]) {
      return args[index + 1];
    }
    if (args[index].startsWith('--profile=')) {
      return args[index].slice('--profile='.length);
    }
  }
  return null;
}

function registerTestHooks() {
  if (process.env.CERBERUS_TEST !== '1' && process.env.KEDR_TEST !== '1') {
    return;
  }
  globalThis.__cerberusTest = {
    dataDir,
    get dataLocation() {
      return dataLocation;
    },
    get dataLocationMigration() {
      return dataLocationMigration;
    },
    get dataLocationError() {
      return dataLocationError;
    },
    get appStore() {
      return appStore;
    },
    get profileStore() {
      return profileStore;
    },
    get extensionManager() {
      return extensionManager;
    },
    get downloadManager() {
      return downloadManager;
    },
    get passwordVault() {
      return passwordVault;
    },
    get defaultBrowserService() {
      return defaultBrowserService;
    },
    get startupService() {
      return startupService;
    },
    get themeStore() {
      return themeStore;
    },
    get adblockService() {
      return adblockService;
    },
    get managerWindow() {
      return managerWindow;
    },
    buildManagerState,
    prepareDataLocationChange: (target) =>
      prepareDataLocationChange({
        targetDir: target,
        dataDir,
        configPath: dataLocation.configPath,
      }),
    cancelDataLocationChange: () =>
      cancelPendingDataLocationChange({
        dataDir,
        configPath: dataLocation.configPath,
      }),
    validateDataLocationTarget: (target) => validateDataLocationTarget(dataDir, target),
    openProfile,
    openPrivateWindow,
    closeProfile,
    deleteProfile,
    requestQuit,
    showManager,
    getRuntime,
    getPendingLink: () => pendingLink,
    handleExternalLink,
    clearPendingLink,
    getSession: (profileId) => getRuntime(profileId).session,
    getControllerForWebContents,
    getControllers: () =>
      [...runtimes.values()].flatMap((runtime) => [...runtime.controllers.values()]),
  };
  globalThis.__kedrTest = globalThis.__cerberusTest;
}

async function start() {
  if (dataLocationMissing) {
    throw new Error(dataLocationError);
  }
  starting = true;
  initLogger(dataDir);
  logEvent('app-start', {
    version: pkg.version,
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    dataDir,
  });
  appStore = new AppStore(dataDir);
  adblockService = new AdblockService({ appStore, logger: logEvent });
  themeStore.init(dataDir);
  profileStore = new ProfileStore(dataDir);
  passwordVault = new PasswordVault(dataDir);
  defaultBrowserService = createDefaultBrowserService({ app, shell });
  startupService = createStartupService({
    app,
    platform: process.platform,
    env: process.env,
    testMode: process.env.CERBERUS_TEST === '1' || process.env.KEDR_TEST === '1',
  });
  cleanupTrash();
  downloadManager = new DownloadManager({
    dataDir,
    onChange: (profileId) => {
      broadcastBrowserProfile(profileId);
    },
    onCompleted: (profileId, record) => {
      const runtime = runtimes.get(profileId);
      if (!runtime) {
        return;
      }
      for (const controller of runtime.controllers.values()) {
        controller.notify(`Загрузка завершена: ${record.filename}`);
      }
      broadcastBrowserProfile(profileId);
    },
  });
  extensionManager = new ExtensionManager({
    dataDir,
    profileStore,
    appStore,
    getSession: (profileId) => getRuntime(profileId).session,
    onChange: () => {
      broadcastManager();
      for (const runtime of runtimes.values()) {
        for (const controller of runtime.controllers.values()) {
          controller.refreshProfile();
        }
      }
    },
  });
  applyThemeSource(appStore.settings.theme);
  nativeTheme.on('updated', () => {
    if (!appStore || appStore.settings.theme !== 'system') {
      return;
    }
    if (managerWindow) {
      managerWindow.applyTheme();
    }
    for (const runtime of runtimes.values()) {
      for (const controller of runtime.controllers.values()) {
        controller.applyTheme();
      }
    }
    broadcastManager();
  });

  registerIpc({
    appStore,
    profileStore,
    dataDir,
    adblockService,
    getManagerWindow: () => managerWindow,
    getControllerForWebContents,
    getPasswordVault: () => passwordVault,
    getExtensionManager: () => extensionManager,
    getDefaultBrowserService: () => defaultBrowserService,
    getStartupService: () => startupService,
    getDataLocation: () => dataLocation,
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
    refreshTheme,
    themeStore,
    broadcastManager,
    broadcastAll,
    refreshProfileEverywhere,
    refreshAdblockEverywhere,
  });

  buildApplicationMenu({
    getController: focusedController,
    showManager,
    openPrivateWindow,
    requestQuit,
    getVersions: () => ({
      app: pkg.version,
      chromium: process.versions.chrome,
      electron: process.versions.electron,
      node: process.versions.node,
      v8: process.versions.v8,
    }),
    isDev: !app.isPackaged || process.argv.includes('--dev'),
  });

  registerTestHooks();
  showManager();
  starting = false;
  logEvent('app-ready', { profiles: profileStore.list().length });

  const profileId = cliProfileId();
  const launchUrl = parseLaunchUrl(process.argv.slice(1));
  if (launchUrl && profileId) {
    pendingLink = launchUrl;
  }
  if (profileId) {
    try {
      await openProfile(profileId);
    } catch (error) {
      reportError(error);
    }
  } else if (launchUrl) {
    handleExternalLink(launchUrl);
  }
}

if (!hasLock) {
  app.quit();
} else {
  initializeDataLocation();
  app.on('second-instance', (_event, argv) => {
    const launchUrl = parseLaunchUrl(argv);
    if (launchUrl) {
      handleExternalLink(launchUrl);
      return;
    }
    showManager();
  });

  app.whenReady().then(start).catch((error) => {
    startError = error;
    logEvent('startup-error', { error: error.message, stack: error.stack });
    console.error(error);
    dialog.showErrorBox(
      'Cerberus не удалось запустить',
      `Произошла ошибка при запуске: ${error.message}\n\nЖурнал: ${path.join(dataDir, 'logs', 'startup.log')}`,
    );
    app.exit(1);
  });

  app.on('browser-window-focus', (_event, win) => {
    const controller = getControllerForWebContents(win.webContents);
    if (controller) {
      lastController = controller;
    }
  });

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
  });

  app.on('window-all-closed', () => {
    if (!quitting) {
      maybeQuitIfIdle();
    }
  });

  app.on('activate', () => {
    showManager();
  });

  app.on('before-quit', () => {
    quitting = true;
    for (const runtime of runtimes.values()) {
      try {
        runtime.sessionStore.flush(true);
        runtime.historyStore.flush();
        runtime.session.flushStorageData();
      } catch {
        // Завершение не должно зависать из-за ошибки записи.
      }
    }
    if (downloadManager) {
      downloadManager.flushAll();
    }
  });

  app.on('will-quit', () => {
    if (downloadManager) {
      downloadManager.cancelAll();
    }
  });

  process.on('uncaughtException', (error) => {
    handleProcessError('uncaught-exception', error);
  });

  process.on('unhandledRejection', (error) => {
    handleProcessError('unhandled-rejection', error);
  });
}

function flushAllSessions() {
  for (const runtime of runtimes.values()) {
    for (const controller of runtime.controllers.values()) {
      try {
        controller.saveWindowState(false);
      } catch {
        // Окно могло закрываться параллельно.
      }
    }
    try {
      runtime.sessionStore.flush(true);
      runtime.historyStore.flush();
    } catch {
      // Запись не должна мешать аварийному завершению.
    }
  }
}

function handleProcessError(kind, error) {
  const message = error && error.message ? error.message : String(error);
  console.error(`[cerberus] ${kind}`, error);
  try {
    logEvent(kind, {
      message,
      stack: error && error.stack ? error.stack : null,
    });
  } catch {
    // Журнал может быть недоступен.
  }
  try {
    flushAllSessions();
  } catch {
    // Сессия могла ещё не создаваться.
  }
  if (handlingProcessError || quitting) {
    return;
  }
  handlingProcessError = true;
  if (!app.isReady() || process.env.CERBERUS_TEST === '1') {
    handlingProcessError = false;
    return;
  }
  let choice = 1;
  try {
    choice = dialog.showMessageBoxSync({
      type: 'error',
      title: 'Cerberus: внутренняя ошибка',
      message: 'Приложение столкнулось с внутренней ошибкой.',
      detail:
        'Сессия сохранена. После перезапуска вкладки восстановятся. Если ошибка повторяется, пришлите журнал из папки данных.\n\n' +
        message.slice(0, 500),
      buttons: ['Перезапустить', 'Продолжить'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
  } catch {
    choice = 1;
  }
  if (choice === 0) {
    app.relaunch();
    app.exit(1);
    return;
  }
  handlingProcessError = false;
}

module.exports = {
  buildManagerState,
};
