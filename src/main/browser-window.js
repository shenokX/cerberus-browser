'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  BrowserWindow,
  Menu,
  WebContentsView,
  clipboard,
  dialog,
  screen,
  shell,
} = require('electron');

const { burnProfileData } = require('./burn');
const { normalizeSite } = require('./passwords');
const {
  parseOfficialStoreId,
  validateExtensionUrl,
} = require('./extension-actions');
const { clampWindowBounds } = require('./bounds');
const { logEvent } = require('./logger');
const { permissionSummary } = require('./permissions');
const { tabMenuIcon } = require('./tab-menu-icons');
const { isDark, tokensToPalette } = require('./theme');
const themeStore = require('./theme-store');
const { ToastWindow } = require('./toast-window');
const {
  INTERNAL_PAGES,
  NEW_TAB_URL,
  getOrigin,
  getSecurity,
  internalPageFromUrl,
  internalPageTitle,
  internalPageUrl,
  isNewTabUrl,
  resolveInput,
  sanitizeExternalUrl,
  siteKey,
} = require('./urls');

const CHROME_HEIGHT = 86;
const TAB_STRIP_HEIGHT = 40;
const FIND_BAR_HEIGHT = 44;
const BOOKMARKS_BAR_HEIGHT = 34;
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const GROUP_COLORS = ['#ffd23f', '#ff9f1c', '#ff3d8b', '#2ec5f2', '#8b5cf6', '#3ddc84'];
const FREEZE_TICK_MS = 60000;
const MAX_NAVIGATION_ENTRIES = 40;
const EXTENSION_POPUP_MIN_WIDTH = 320;
const EXTENSION_POPUP_MIN_HEIGHT = 240;
const EXTENSION_POPUP_MAX_WIDTH = 1000;
const EXTENSION_POPUP_MAX_HEIGHT = 900;
const EXTENSION_POPUP_FALLBACK_WIDTH = 820;
const EXTENSION_POPUP_FALLBACK_HEIGHT = 620;
const EXTENSION_WINDOW_GAP = 12;
const EXTENSION_WINDOW_MARGIN = 8;
const AUTOFILL_REQUEST_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function passwordSiteForUrl(value) {
  if (!/^https?:/i.test(String(value || ''))) {
    return null;
  }
  try {
    return normalizeSite(value);
  } catch {
    return null;
  }
}

const MEASURE_EXTENSION_DOCUMENT = `(() => {
  const root = document.documentElement;
  const body = document.body;
  const width = Math.max(
    root ? root.scrollWidth : 0,
    body ? body.scrollWidth : 0,
    window.innerWidth || 0,
  );
  const height = Math.max(
    root ? root.scrollHeight : 0,
    body ? body.scrollHeight : 0,
    window.innerHeight || 0,
  );
  return { width, height };
})()`;
const LOAD_ERRORS = {
  '-106': {
    title: 'Нет подключения к интернету',
    text: 'Проверьте сеть и повторите попытку. Если интернет работает, возможно, сайт временно недоступен.',
  },
  '-105': {
    title: 'Адрес не найден',
    text: 'Проверьте написание адреса. Возможно, сайт переехал или домен больше не существует.',
  },
  '-102': {
    title: 'Соединение отклонено',
    text: 'Сайт не принял подключение. Повторите попытку позже.',
  },
  '-118': {
    title: 'Сайт не отвечает',
    text: 'Сервер слишком долго не отвечает. Проверьте соединение и повторите попытку.',
  },
  '-202': {
    title: 'Сертификат сайта недействителен',
    text: 'Соединение не защищено, поэтому браузер не открыл страницу. Cerberus не предлагает обходить проверку сертификата одним нажатием.',
  },
  '-201': {
    title: 'Сертификат сайта недействителен',
    text: 'Соединение не защищено, поэтому браузер не открыл страницу. Cerberus не предлагает обходить проверку сертификата одним нажатием.',
  },
  '-7': {
    title: 'Соединение прервано',
    text: 'Сайт закрыл соединение до загрузки страницы. Повторите попытку.',
  },
};

function normalizeNavigation(raw) {
  if (!raw || !Array.isArray(raw.entries) || raw.entries.length === 0) {
    return null;
  }
  const rawIndex = Number.isInteger(raw.index) ? raw.index : raw.entries.length - 1;
  const all = [];
  let active = -1;
  for (let position = 0; position < raw.entries.length; position += 1) {
    const entry = raw.entries[position];
    const url = entry && typeof entry.url === 'string' ? sanitizeExternalUrl(entry.url) : null;
    if (!url) {
      continue;
    }
    if (position === rawIndex) {
      active = all.length;
    }
    all.push({
      url,
      title: String(entry.title || '').slice(0, 300),
      pageState:
        typeof entry.pageState === 'string' && entry.pageState.length <= 256 * 1024
          ? entry.pageState
          : undefined,
    });
  }
  if (all.length === 0) {
    return null;
  }
  if (active < 0) {
    active = all.length - 1;
  }
  if (all.length <= MAX_NAVIGATION_ENTRIES) {
    return { entries: all, index: active };
  }
  let start = Math.max(0, active - Math.floor(MAX_NAVIGATION_ENTRIES / 2));
  if (start + MAX_NAVIGATION_ENTRIES > all.length) {
    start = all.length - MAX_NAVIGATION_ENTRIES;
  }
  return {
    entries: all.slice(start, start + MAX_NAVIGATION_ENTRIES),
    index: active - start,
  };
}

function readNavigation(contents) {
  if (!contents || contents.isDestroyed()) {
    return null;
  }
  try {
    const history = contents.navigationHistory;
    return normalizeNavigation({
      entries: history.getAllEntries(),
      index: history.getActiveIndex(),
    });
  } catch {
    return null;
  }
}

function hostFromUrl(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function freezeWhitelisted(url, list) {
  const host = hostFromUrl(url);
  if (!host) {
    return false;
  }
  return list.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

function describeLoadError(code, description) {
  const known = LOAD_ERRORS[String(code)];
  return {
    code: Number(code) || 0,
    title: known ? known.title : 'Не удалось открыть страницу',
    text: known
      ? known.text
      : 'Сайт не ответил или загрузка прервалась. Повторите попытку.',
    detail: String(description || '').slice(0, 200),
  };
}
const STORAGE_TYPES = [
  'cookies',
  'localstorage',
  'indexeddb',
  'websql',
  'serviceworkers',
  'cachestorage',
  'shadercache',
  'filesystem',
];

function validGroupColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? value : GROUP_COLORS[0];
}

function clampZoom(value) {
  const zoom = Number(value);
  if (!Number.isFinite(zoom)) {
    return 1;
  }
  return Math.min(3, Math.max(0.5, zoom));
}

function boundedExtensionDimension(value, fallback, minimum, maximum) {
  const limit = Math.max(minimum, Math.round(Number(maximum) || 0));
  const number = Number(value);
  const target = Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
  return Math.min(limit, Math.max(minimum, target));
}

function clampExtensionWindowPosition(bounds, workArea) {
  const minX = workArea.x + EXTENSION_WINDOW_MARGIN;
  const minY = workArea.y + EXTENSION_WINDOW_MARGIN;
  const maxX = workArea.x + workArea.width - bounds.width - EXTENSION_WINDOW_MARGIN;
  const maxY = workArea.y + workArea.height - bounds.height - EXTENSION_WINDOW_MARGIN;
  return {
    x: Math.max(minX, Math.min(Math.round(bounds.x), Math.max(minX, maxX))),
    y: Math.max(minY, Math.min(Math.round(bounds.y), Math.max(minY, maxY))),
    width: bounds.width,
    height: bounds.height,
  };
}

function tabSnapshot(tab) {
  return {
    id: tab.id,
    url: tab.url || NEW_TAB_URL,
    internal: tab.internal || null,
    title: tab.title || '',
    pinned: Boolean(tab.pinned),
    groupId: tab.groupId || null,
    zoom: clampZoom(tab.zoom),
    frozen: Boolean(tab.frozen),
    muted: Boolean(tab.muted),
    scrollY: Number(tab.scrollY) || 0,
    navigation: tab.navigation || (tab.internal ? null : readNavigation(tab.view?.webContents)),
  };
}

class BrowserWindowController {
  constructor(options) {
    this.profile = options.profile;
    this.runtime = options.runtime;
    this.appStore = options.appStore;
    this.dataDir = options.dataDir;
    this.extensionManager = options.extensionManager;
    this.downloadManager = options.downloadManager;
    this.passwordVault = options.passwordVault;
    this.adblockService = options.adblockService || null;
    this.onGlobalAdblockChange = options.onGlobalAdblockChange || (() => {});
    this.lastSiteUrl = '';
    this.onChange = options.onChange || (() => {});
    this.onClosed = options.onClosed || (() => {});
    this.onOpenManager = options.onOpenManager || (() => {});
    this.onNewWindow = options.onNewWindow || (() => {});
    this.onOpenInProfile = options.onOpenInProfile || (() => {});
    this.onCloseProfile = options.onCloseProfile || (() => {});
    this.onQuit = options.onQuit || (() => {});
    this.onRequestClose = options.onRequestClose || (() => false);
    this.onBookmarksBarChange = options.onBookmarksBarChange || (() => {});

    this.windowId = options.windowState?.id || crypto.randomUUID();
    this.sessionStore = this.runtime.sessionStore;
    this.historyStore = this.runtime.historyStore;
    this.bookmarkStore = this.runtime.bookmarkStore;
    this.tabs = new Map();
    this.groups = [];
    this.activeTabId = null;
    this.panel = null;
    this.closed = false;
    this.removeOnClose = true;
    this.allowClose = false;
    this.chromeReady = false;
    this.pushTimer = null;
    this.saveTimer = null;
    this.faviconCache = new Map();
    this.findBarHeight = 0;
    this.findTabId = null;
    this.fullscreenPage = null;
    this.overlayOpen = false;
    this.overlayRequested = false;
    this.autofillOffer = null;
    this.autofillOfferTimer = null;
    this.autofillProbes = new Map();
    this.toastWindow = null;
    this.darkTheme = isDark(options.appStore.settings.theme);
    this.initialState = options.windowState || null;
    this.freezeTimer = null;
    this.popups = new Set();
    this.extensionWindows = new Set();
    this.chromeCrashTimer = null;

    this.restoreTabs(options.windowState);
    this.createWindow(options.windowState);
    this.runtime.controllers.set(this.windowId, this);
    this.startFreezeTimer();
    this.saveWindowState(false);
  }

  restoreTabs(state) {
    const groups = Array.isArray(state?.groups) ? state.groups : [];
    const groupIds = new Set();
    for (const group of groups) {
      if (!group || !group.id || groupIds.has(group.id)) {
        continue;
      }
      groupIds.add(group.id);
      this.groups.push({
        id: group.id,
        name: String(group.name || 'Группа').slice(0, 30),
        color: validGroupColor(group.color),
      });
    }
    const tabs = Array.isArray(state?.tabs) ? state.tabs : [];
    for (const raw of tabs) {
      if (!raw || typeof raw !== 'object') {
        continue;
      }
      let id = raw.id || crypto.randomUUID();
      if (this.tabs.has(id)) {
        id = crypto.randomUUID();
      }
      const groupId = groupIds.has(raw.groupId) ? raw.groupId : null;
      const tab = this.createTabObject({
        ...raw,
        id,
        groupId: raw.pinned ? null : groupId,
      });
      this.tabs.set(id, tab);
    }
    this.activeTabId =
      state?.activeTabId && this.tabs.has(state.activeTabId)
        ? state.activeTabId
        : [...this.tabs.keys()][0] || null;
    if (this.tabs.size === 0) {
      const tab = this.createTabObject({});
      this.tabs.set(tab.id, tab);
      this.activeTabId = tab.id;
    }
    for (const tab of this.tabs.values()) {
      tab.lastActiveAt = Date.now();
      const pinnedExempt =
        tab.pinned && !this.appStore.settings.freezePinnedTabs;
      if (tab.id !== this.activeTabId && !tab.internal && !pinnedExempt) {
        tab.frozen = true;
      }
    }
    this.sortPinnedTabs();
  }

  createTabObject(raw = {}) {
    const internal = raw.internal && INTERNAL_PAGES[raw.internal]
      ? raw.internal
      : internalPageFromUrl(raw.url) || (isNewTabUrl(raw.url) ? 'newtab' : null);
    const url = internal
      ? internalPageUrl(internal)
      : sanitizeExternalUrl(raw.url) || NEW_TAB_URL;
    return {
      id: raw.id || crypto.randomUUID(),
      url,
      internal: internal || null,
      title: String(raw.title || '') || (internal ? internalPageTitle(internal) : ''),
      pinned: Boolean(raw.pinned),
      groupId: raw.pinned ? null : raw.groupId || null,
      zoom: clampZoom(raw.zoom),
      favicon: null,
      loading: false,
      crashed: false,
      frozen: Boolean(raw.frozen) && !internal,
      muted: Boolean(raw.muted),
      navigation: internal ? null : normalizeNavigation(raw.navigation),
      scrollY: internal ? 0 : Math.max(0, Number(raw.scrollY) || 0),
      formDirty: false,
      error: null,
      lastActiveAt: Date.now(),
      view: null,
    };
  }

  createWindow(state) {
    const palette = tokensToPalette(
      themeStore.tokensFor(this.appStore.settings, this.effectiveDark()),
    );
    const bounds = clampWindowBounds(state?.bounds);
    this.win = new BrowserWindow({
      ...bounds,
      minWidth: 900,
      minHeight: 600,
      show: false,
      backgroundColor: palette.background,
      titleBarStyle: 'hidden',
      titleBarOverlay: process.platform !== 'win32' && {
        color: palette.titleBar,
        symbolColor: palette.symbol,
        height: TAB_STRIP_HEIGHT,
      },
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'chrome.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
      },
    });
    this.win.setTitle(`${this.profile.name} - Cerberus`);
    this.win.setMenuBarVisibility(false);
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.win.webContents.on('will-attach-webview', (event) => event.preventDefault());
    this.win.webContents.on('render-process-gone', (_event, details) => {
      if (this.closed || details.reason === 'clean-exit') {
        return;
      }
      this.cancelAutofillOffer({ notify: false, reason: 'chrome-gone' });
      this.endOverlay();
      logEvent('chrome-renderer-gone', {
        profileId: this.profile.id,
        windowId: this.windowId,
        reason: details.reason,
        exitCode: details.exitCode,
      });
      try {
        this.saveWindowState(false);
        this.sessionStore.scheduleSave(false);
      } catch {
        // Состояние уже могло быть записано при закрытии окна.
      }
      if (this.chromeCrashTimer) {
        return;
      }
      this.chromeCrashTimer = setTimeout(() => {
        this.chromeCrashTimer = null;
        if (this.closed || !this.win || this.win.isDestroyed()) {
          return;
        }
        this.chromeReady = false;
        this.win.webContents.reload();
      }, 700);
      if (this.chromeCrashTimer.unref) {
        this.chromeCrashTimer.unref();
      }
    });
    const chromeUrl = pathToFileURL(
      path.join(__dirname, '..', 'renderer', 'chrome', 'index.html'),
    ).href;
    this.win.webContents.on('will-navigate', (event, url) => {
      if (url !== chromeUrl) {
        event.preventDefault();
      }
    });

    this.win.webContents.once('did-finish-load', () => {
      this.chromeReady = true;
      this.pushState(true);
      logEvent('browser-chrome-ready', {
        profileId: this.profile.id,
        windowId: this.windowId,
      });
    });

    this.win.once('ready-to-show', () => {
      if (state?.maximized) {
        this.win.maximize();
      }
      this.win.show();
      this.win.focus();
    });

    this.win.on('resize', () => {
      this.layout();
      this.scheduleSave();
      this.schedulePush();
    });
    this.win.on('move', () => {
      this.scheduleSave();
    });
    this.win.on('maximize', () => {
      this.scheduleSave();
      this.schedulePush();
    });
    this.win.on('unmaximize', () => {
      this.scheduleSave();
      this.schedulePush();
    });
    this.win.on('enter-full-screen', () => {
      this.layout();
      this.schedulePush();
    });
    this.win.on('leave-full-screen', () => {
      this.layout();
      this.schedulePush();
    });
    this.win.on('focus', () => {
      this.sessionStore.data.lastActiveWindowId = this.windowId;
      this.sessionStore.scheduleSave(false);
    });
    this.win.on('close', (event) => {
      if (!this.allowClose && this.removeOnClose && this.onRequestClose(this)) {
        event.preventDefault();
        return;
      }
      const cleanExit = this.removeOnClose ? this.runtime.controllers.size <= 1 : true;
      this.saveWindowState(cleanExit);
    });
    this.win.on('closed', () => {
      this.cleanup();
    });

    this.win.loadFile(path.join(__dirname, '..', 'renderer', 'chrome', 'index.html'));
    this.showActiveView();
    this.layout();
  }

  activeTab() {
    return this.tabs.get(this.activeTabId) || null;
  }

  canUseView(tab, view) {
    if (this.closed || !this.win || this.win.isDestroyed() || tab.view !== view) {
      return false;
    }
    try {
      const contents = view.webContents;
      return Boolean(contents && !contents.isDestroyed());
    } catch {
      return false;
    }
  }

  ensureView(tab) {
    if (tab.view) {
      return tab.view;
    }
    const view = new WebContentsView({
      webPreferences: {
        session: this.runtime.session,
        preload: path.join(__dirname, '..', 'preload', 'page.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
        backgroundThrottling: true,
      },
    });
    tab.view = view;
    if (tab.zoom && tab.zoom !== 1) {
      view.webContents.setZoomFactor(tab.zoom);
    }
    if (tab.muted) {
      view.webContents.setAudioMuted(true);
    }
    this.win.contentView.addChildView(view);
    view.setVisible(false);
    view.setBounds(this.viewBounds());
    this.attachTabEvents(tab, view);
    if (!isNewTabUrl(tab.url)) {
      tab.loading = true;
      if (tab.navigation) {
        tab.restoring = true;
        view.webContents.navigationHistory
          .restore(tab.navigation)
          .then(() => {
            if (!this.canUseView(tab, view)) {
              return;
            }
            tab.navigation = null;
            tab.scrollY = 0;
            tab.restoring = false;
          })
          .catch((error) => {
            if (!this.canUseView(tab, view)) {
              return;
            }
            tab.navigation = null;
            tab.restoring = false;
            logEvent('tab-restore-error', { url: tab.url, error: error.message });
            view.webContents.loadURL(tab.url).catch((loadError) => {
              if (!this.canUseView(tab, view)) {
                return;
              }
              if (!/ERR_ABORTED/.test(loadError.message)) {
                logEvent('tab-load-error', { url: tab.url, error: loadError.message });
              }
            });
          });
      } else {
        view.webContents.loadURL(tab.url).catch((error) => {
          if (!this.canUseView(tab, view)) {
            return;
          }
          if (!/ERR_ABORTED/.test(error.message)) {
            logEvent('tab-load-error', { url: tab.url, error: error.message });
          }
        });
      }
    }
    return view;
  }

  attachTabEvents(tab, view) {
    const contents = view.webContents;
    contents.on('enter-html-full-screen', () => {
      this.fullscreenPage = contents;
    });
    const clearFullscreenPage = () => {
      if (this.fullscreenPage === contents) {
        this.fullscreenPage = null;
      }
    };
    contents.on('leave-html-full-screen', clearFullscreenPage);
    contents.once('destroyed', clearFullscreenPage);
    contents.setWindowOpenHandler((details) => {
      const safe = sanitizeExternalUrl(details.url);
      if (!safe) {
        return { action: 'deny' };
      }
      const wantsPopup =
        details.disposition === 'new-window' || Boolean(String(details.features || '').trim());
      if (!wantsPopup) {
        this.addTab({ url: safe, activate: true });
        return { action: 'deny' };
      }
      logEvent('tab-open-popup', {
        profileId: this.profile.id,
        windowId: this.windowId,
        tabId: tab.id,
        url: safe,
      });
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          minWidth: 360,
          minHeight: 420,
          parent: this.win,
          show: false,
          autoHideMenuBar: true,
          backgroundColor: tokensToPalette(
            themeStore.tokensFor(this.appStore.settings, this.effectiveDark()),
          ).background,
          title: 'Вход',
          webPreferences: {
            session: this.runtime.session,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webSecurity: true,
            spellcheck: true,
            backgroundThrottling: true,
          },
        },
      };
    });
    contents.on('did-create-window', (popup) => {
      this.trackPopup(popup);
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());

    contents.on('did-start-loading', () => {
      this.invalidateAutofill(tab, 'navigation');
      tab.loading = true;
      tab.crashed = false;
      tab.formDirty = false;
      this.schedulePush();
    });

    contents.ipc.on('page:form-state', (_event, dirty) => {
      tab.formDirty = Boolean(dirty);
    });

    contents.ipc.on('page:scroll', (_event, payload) => {
      const y = Number(payload && payload.y);
      if (Number.isFinite(y)) {
        tab.scrollY = Math.max(0, Math.round(y));
      }
    });

    contents.on('did-stop-loading', () => {
      tab.loading = false;
      this.syncTabFromContents(tab);
      this.schedulePush();
      this.scheduleSave();
      logEvent('tab-ready', {
        profileId: this.profile.id,
        windowId: this.windowId,
        tabId: tab.id,
        url: tab.url,
      });
    });

    contents.on('did-navigate', (_event, url) => {
      this.invalidateAutofill(tab, 'navigation');
      tab.url = url;
      tab.adblockBlocked = 0;
      if (/^https?:/i.test(url || '')) {
        this.lastSiteUrl = url;
      }
      this.syncTabFromContents(tab);
      this.historyStore.add({ url, title: tab.title || url });
      this.schedulePush();
      this.scheduleSave();
    });

    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) {
        return;
      }
      this.invalidateAutofill(tab, 'navigation');
      tab.url = url;
      this.syncTabFromContents(tab);
      this.historyStore.add({ url, title: tab.title || url });
      this.schedulePush();
      this.scheduleSave();
    });

    contents.on('page-title-updated', (_event, title) => {
      tab.title = title || tab.title;
      this.historyStore.updateTitle(tab.url, tab.title);
      this.schedulePush();
      this.scheduleSave();
    });

    contents.on('page-favicon-updated', (_event, favicons) => {
      const favicon = Array.isArray(favicons) ? favicons[0] : null;
      if (favicon) {
        this.loadFavicon(tab, favicon);
      }
    });

    contents.on('did-fail-load', (_event, errorCode, errorDescription, failedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) {
        return;
      }
      tab.loading = false;
      tab.frozen = false;
      tab.restoring = false;
      tab.error = describeLoadError(errorCode, errorDescription);
      logEvent('tab-load-error', {
        url: failedUrl || tab.url,
        code: errorCode,
        description: errorDescription,
      });
      if (this.activeTabId === tab.id) {
        this.showActiveView();
      }
      this.schedulePush();
      this.scheduleSave();
    });

    contents.on('did-finish-load', () => {
      if (tab.scrollY > 0 && !tab.navigation && !tab.restoring) {
        const scroll = Math.max(0, Math.round(tab.scrollY));
        contents
          .executeJavaScript(`window.scrollTo(0, ${scroll})`, true)
          .catch(() => {});
      }
      if (!tab.restoring) {
        tab.scrollY = 0;
      }
      this.applyAdblockCosmetics(tab, contents);
    });

    contents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') {
        return;
      }
      tab.loading = false;
      tab.crashed = true;
      tab.frozen = false;
      tab.restoring = false;
      tab.error = {
        code: 0,
        title: 'Страница остановилась',
        text: 'Chromium завершил процесс этой страницы. Черновики в полях могли не сохраниться, но остальные вкладки работают.',
        detail: String(details.reason || '').slice(0, 200),
      };
      logEvent('tab-renderer-gone', {
        profileId: this.profile.id,
        windowId: this.windowId,
        tabId: tab.id,
        url: tab.url,
        reason: details.reason,
        exitCode: details.exitCode,
      });
      this.disposeView(tab);
      tab.view = null;
      if (this.activeTabId === tab.id) {
        this.showActiveView();
      }
      this.schedulePush();
      this.scheduleSave();
    });

    contents.on('found-in-page', (_event, result) => {
      if (!this.win || this.win.isDestroyed() || !this.chromeReady) {
        return;
      }
      this.win.webContents.send('browser:find-result', {
        active: result.activeMatchOrdinal || 0,
        matches: result.matches || 0,
        final: Boolean(result.finalUpdate),
      });
    });

    contents.on('context-menu', (_event, params) => {
      this.showPageContextMenu(tab, params);
    });
  }

  trackPopup(popup) {
    if (!popup || popup.isDestroyed()) {
      return;
    }
    this.popups.add(popup);
    popup.setMenuBarVisibility(false);
    popup.webContents.setWindowOpenHandler(({ url }) => {
      const safe = sanitizeExternalUrl(url);
      if (safe) {
        popup.loadURL(safe).catch(() => {});
      }
      return { action: 'deny' };
    });
    popup.webContents.on('will-navigate', (event, url) => {
      if (!sanitizeExternalUrl(url)) {
        event.preventDefault();
      }
    });
    popup.webContents.on('will-redirect', (event, url) => {
      if (!sanitizeExternalUrl(url)) {
        event.preventDefault();
      }
    });
    popup.webContents.on('render-process-gone', (_event, details) => {
      logEvent('popup-renderer-gone', {
        profileId: this.profile.id,
        reason: details.reason,
        exitCode: details.exitCode,
      });
    });
    popup.once('ready-to-show', () => {
      if (!popup.isDestroyed()) {
        popup.show();
        popup.focus();
      }
    });
    popup.on('closed', () => {
      this.popups.delete(popup);
    });
  }

  closePopups() {
    for (const popup of [...this.popups]) {
      if (!popup.isDestroyed()) {
        popup.destroy();
      }
    }
    this.popups.clear();
    this.closeExtensionWindows();
  }

  syncTabFromContents(tab) {
    if (!tab.view || tab.view.webContents.isDestroyed()) {
      return;
    }
    const url = tab.view.webContents.getURL();
    if (url) {
      tab.url = url;
    }
    const title = tab.view.webContents.getTitle();
    if (title) {
      tab.title = title;
    }
  }

  async loadFavicon(tab, faviconUrl) {
    if (!faviconUrl) {
      return;
    }
    if (faviconUrl.startsWith('data:image/')) {
      tab.favicon = faviconUrl;
      this.schedulePush();
      return;
    }
    if (!/^https?:/i.test(faviconUrl)) {
      return;
    }
    let cacheKey;
    try {
      cacheKey = new URL(faviconUrl).origin;
    } catch {
      return;
    }
    if (this.faviconCache.has(cacheKey)) {
      tab.favicon = this.faviconCache.get(cacheKey);
      this.schedulePush();
      return;
    }
    try {
      const response = await this.runtime.session.fetch(faviconUrl, {
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) {
        return;
      }
      const type = (response.headers.get('content-type') || '').split(';')[0];
      if (!type.startsWith('image/')) {
        return;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > 96 * 1024) {
        return;
      }
      const dataUrl = `data:${type};base64,${buffer.toString('base64')}`;
      this.faviconCache.set(cacheKey, dataUrl);
      tab.favicon = dataUrl;
      this.schedulePush();
    } catch {
      // Иконка не критична для работы вкладки.
    }
  }

  viewBounds() {
    const [width, height] = this.win.getContentSize();
    const bookmarks = this.appStore.settings.bookmarksBar ? BOOKMARKS_BAR_HEIGHT : 0;
    const offset = this.win.isFullScreen() ? 0 : CHROME_HEIGHT + bookmarks + this.findBarHeight;
    return {
      x: 0,
      y: offset,
      width,
      height: Math.max(0, height - offset),
    };
  }

  layout() {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    const bounds = this.viewBounds();
    for (const tab of this.tabs.values()) {
      if (tab.view) {
        tab.view.setBounds(bounds);
      }
    }
  }

  showActiveView() {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    for (const tab of this.tabs.values()) {
      if (tab.view) {
        tab.view.setVisible(false);
      }
    }
    if (this.overlayOpen) {
      return;
    }
    const active = this.activeTab();
    if (!active || active.internal || isNewTabUrl(active.url) || active.error) {
      return;
    }
    if (active.frozen) {
      active.frozen = false;
    }
    const view = this.ensureView(active);
    view.setVisible(true);
    view.setBounds(this.viewBounds());
  }

  async beginOverlay() {
    const tab = this.activeTab();
    const usable =
      tab &&
      !tab.internal &&
      !isNewTabUrl(tab.url) &&
      tab.view &&
      !tab.view.webContents.isDestroyed();
    if (!usable) {
      return { image: null, hidden: false };
    }
    this.overlayRequested = true;
    let image = null;
    try {
      const snapshot = await tab.view.webContents.capturePage();
      if (!snapshot.isEmpty()) {
        image = snapshot.toDataURL();
      }
    } catch {
      image = null;
    }
    if (!this.overlayRequested || this.closed || !this.tabs.has(tab.id)) {
      return { image: null, hidden: false };
    }
    if (tab.view && !tab.view.webContents.isDestroyed()) {
      tab.view.setVisible(false);
      this.overlayOpen = true;
      return { image, hidden: true };
    }
    return { image: null, hidden: false };
  }

  endOverlay() {
    this.overlayRequested = false;
    if (!this.overlayOpen) {
      return;
    }
    this.overlayOpen = false;
    this.showActiveView();
  }

  canOfferAutofill(tab) {
    return Boolean(
      tab &&
        this.activeTabId === tab.id &&
        tab.view &&
        !tab.view.webContents.isDestroyed() &&
        !tab.internal &&
        /^https?:/i.test(tab.url) &&
        this.profile.sharedPasswords !== false &&
        this.passwordVault &&
        this.chromeReady &&
        this.win &&
        !this.win.isDestroyed(),
    );
  }

  autofillSiteForTab(tab) {
    return tab ? passwordSiteForUrl(tab.url) : null;
  }

  autofillAccounts(tab, usernameHint) {
    const site = this.autofillSiteForTab(tab);
    if (!site || !this.passwordVault) {
      return { site: null, accounts: [], usernameHint: '' };
    }
    const hint = String(usernameHint || '').trim().slice(0, 200);
    const accounts = this.passwordVault
      .listForSite(site)
      .filter((item) => !hint || item.username === hint)
      .slice(0, 50)
      .map((item) => ({ id: item.id, username: item.username }));
    return { site, accounts, usernameHint: hint };
  }

  sendToChrome(channel, payload) {
    if (
      this.closed ||
      !this.win ||
      this.win.isDestroyed() ||
      this.win.webContents.isDestroyed() ||
      !this.chromeReady
    ) {
      return false;
    }
    this.win.webContents.send(channel, payload);
    return true;
  }

  clearAutofillOffer() {
    if (this.autofillOfferTimer) {
      clearTimeout(this.autofillOfferTimer);
      this.autofillOfferTimer = null;
    }
    this.autofillOffer = null;
  }

  cancelAutofillProbes(tabId) {
    for (const probe of [...this.autofillProbes.values()]) {
      if (tabId && probe.tabId !== tabId) {
        continue;
      }
      probe.finish(null);
    }
  }

  cancelAutofillOffer({ notify = true, reason = '' } = {}) {
    const offer = this.autofillOffer;
    this.clearAutofillOffer();
    this.cancelAutofillProbes();
    if (!offer) {
      return false;
    }
    if (notify) {
      this.sendToChrome('browser:autofill-close', {
        requestId: offer.requestId,
        reason,
      });
    }
    return true;
  }

  invalidateAutofill(tab, reason = '') {
    if (tab && this.autofillOffer && this.autofillOffer.tabId === tab.id) {
      this.cancelAutofillOffer({ notify: true, reason });
    }
    if (tab) {
      this.cancelAutofillProbes(tab.id);
    }
  }

  normalizeAutofillAnchor(tab, anchor) {
    if (!anchor || typeof anchor !== 'object') {
      return null;
    }
    const zoom = Number(tab && tab.zoom) > 0 ? Number(tab.zoom) : 1;
    const values = ['left', 'top', 'bottom'].map((key) => Number(anchor[key]));
    if (!values.every((value) => Number.isFinite(value))) {
      return null;
    }
    const bounds = this.viewBounds();
    const [left, top, bottom] = values.map((value) =>
      Math.round(Math.min(Math.max(0, value), 100000) * zoom),
    );
    if (bottom <= top) {
      return null;
    }
    return {
      left,
      top: bounds.y + top,
      bottom: bounds.y + bottom,
      viewTop: bounds.y,
      viewBottom: bounds.y + bounds.height,
    };
  }

  beginAutofillOffer({
    tab,
    source,
    accounts,
    site,
    usernameHint,
    anchor,
    requestId: requestedId,
  }) {
    if (
      !this.canOfferAutofill(tab) ||
      !site ||
      !Array.isArray(accounts) ||
      accounts.length === 0
    ) {
      return null;
    }
    const documentUrl =
      tab.view.webContents.mainFrame.url || tab.view.webContents.getURL();
    if (!documentUrl || passwordSiteForUrl(documentUrl) !== site) {
      return null;
    }
    this.cancelAutofillOffer({ notify: true, reason: 'replace' });
    const requestId =
      typeof requestedId === 'string' && AUTOFILL_REQUEST_PATTERN.test(requestedId)
        ? requestedId
        : crypto.randomUUID();
    const offer = {
      requestId,
      tabId: tab.id,
      webContentsId: tab.view.webContents.id,
      url: documentUrl,
      site,
      source: source === 'toolbar' ? 'toolbar' : 'field',
      usernameHint: String(usernameHint || '').slice(0, 200),
      accounts: accounts.map((item) => ({ id: item.id, username: item.username })),
      createdAt: Date.now(),
    };
    this.autofillOffer = offer;
    this.autofillOfferTimer = setTimeout(() => {
      if (this.autofillOffer && this.autofillOffer.requestId === requestId) {
        this.cancelAutofillOffer({ notify: true, reason: 'expired' });
      }
    }, 120000);
    if (this.autofillOfferTimer.unref) {
      this.autofillOfferTimer.unref();
    }
    const sent = this.sendToChrome('browser:autofill-offer', {
      requestId,
      site,
      source: offer.source,
      usernameHint: offer.usernameHint,
      accounts: offer.accounts,
      anchor: this.normalizeAutofillAnchor(tab, anchor),
    });
    if (!sent) {
      this.clearAutofillOffer();
      return null;
    }
    return offer;
  }

  requestAutofillFromPage(event, payload) {
    const tab = this.activeTab();
    if (!this.canOfferAutofill(tab) || tab.view.webContents !== event.sender) {
      return { shown: false };
    }
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame) {
      return { shown: false };
    }
    const frameUrl = frame.url || '';
    const documentUrl =
      tab.view.webContents.mainFrame.url || tab.view.webContents.getURL();
    const site = passwordSiteForUrl(frameUrl);
    const tabSite = this.autofillSiteForTab(tab);
    if (!site || !tabSite || site !== tabSite || frameUrl !== documentUrl) {
      return { shown: false };
    }
    this.cancelAutofillOffer({ notify: true, reason: 'replace' });
    const data = payload && typeof payload === 'object' ? payload : {};
    const { accounts, usernameHint } = this.autofillAccounts(tab, data.username);
    if (accounts.length === 0) {
      return { shown: false };
    }
    const offer = this.beginAutofillOffer({
      tab,
      source: 'field',
      accounts,
      site,
      usernameHint,
      anchor: data.anchor,
      requestId: data.requestId,
    });
    return offer ? { shown: true, requestId: offer.requestId } : { shown: false };
  }

  probeAutofill(tab) {
    return new Promise((resolve) => {
      if (!this.canOfferAutofill(tab)) {
        resolve(null);
        return;
      }
      const requestId = crypto.randomUUID();
      let settled = false;
      const finish = (result) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.autofillProbes.delete(requestId);
        resolve(result);
      };
      const timer = setTimeout(() => finish(null), 500);
      if (timer.unref) {
        timer.unref();
      }
      this.autofillProbes.set(requestId, {
        requestId,
        tabId: tab.id,
        webContentsId: tab.view.webContents.id,
        finish,
      });
      try {
        tab.view.webContents.send('page:autofill-probe', { requestId });
      } catch {
        finish(null);
      }
    });
  }

  handleAutofillProbeResult(sender, payload) {
    const data = payload && typeof payload === 'object' ? payload : {};
    const probe = this.autofillProbes.get(String(data.requestId || ''));
    if (!probe || probe.webContentsId !== sender.id) {
      return;
    }
    const tab = this.tabs.get(probe.tabId);
    if (!tab || !this.canOfferAutofill(tab) || tab.view.webContents !== sender) {
      probe.finish(null);
      return;
    }
    probe.finish({
      requestId: probe.requestId,
      available: Boolean(data.available),
      username: String(data.username || '').slice(0, 200),
      anchor: data.anchor || null,
    });
  }

  async openAutofillFromToolbar() {
    const tab = this.activeTab();
    const site = this.autofillSiteForTab(tab);
    if (!this.canOfferAutofill(tab)) {
      return { shown: false, site };
    }
    const startUrl =
      tab.view.webContents.mainFrame.url || tab.view.webContents.getURL();
    this.cancelAutofillOffer({ notify: true, reason: 'replace' });
    const probe = await this.probeAutofill(tab);
    if (
      !probe ||
      !probe.available ||
      !this.canOfferAutofill(tab) ||
      this.activeTab() !== tab
    ) {
      return { shown: false, site };
    }
    const currentUrl =
      tab.view.webContents.mainFrame.url || tab.view.webContents.getURL();
    const currentSite = this.autofillSiteForTab(tab);
    if (!currentSite || currentSite !== site || currentUrl !== startUrl) {
      return { shown: false, site: currentSite };
    }
    const { accounts, usernameHint } = this.autofillAccounts(tab, probe.username);
    if (accounts.length === 0) {
      return { shown: false, site: currentSite };
    }
    const offer = this.beginAutofillOffer({
      tab,
      source: 'toolbar',
      accounts,
      site: currentSite,
      usernameHint,
      anchor: probe.anchor,
      requestId: probe.requestId,
    });
    return { shown: Boolean(offer), site: currentSite };
  }

  fillAutofillOffer(requestId, accountId) {
    const offer = this.autofillOffer;
    if (!offer || offer.requestId !== requestId) {
      throw new Error('Выбор аккаунта устарел');
    }
    const tab = this.tabs.get(offer.tabId);
    if (!this.canOfferAutofill(tab) || tab.view.webContents.id !== offer.webContentsId) {
      this.cancelAutofillOffer({ notify: true, reason: 'tab-changed' });
      throw new Error('Вкладка или страница изменились');
    }
    const currentUrl =
      tab.view.webContents.mainFrame.url || tab.view.webContents.getURL();
    const site = passwordSiteForUrl(currentUrl);
    if (
      !site ||
      site !== offer.site ||
      currentUrl !== offer.url ||
      this.autofillSiteForTab(tab) !== offer.site
    ) {
      this.cancelAutofillOffer({ notify: true, reason: 'source-changed' });
      throw new Error('Сайт страницы изменился');
    }
    if (!offer.accounts.some((item) => item.id === accountId)) {
      this.cancelAutofillOffer({ notify: true, reason: 'account-changed' });
      throw new Error('Аккаунт больше недоступен');
    }
    const accounts = this.autofillAccounts(tab, offer.usernameHint).accounts;
    if (!accounts.some((item) => item.id === accountId)) {
      this.cancelAutofillOffer({ notify: true, reason: 'account-changed' });
      throw new Error('Аккаунт больше недоступен');
    }
    const data = this.passwordVault
      ? this.passwordVault.autofillForSite(offer.site, accountId)
      : null;
    if (!data || !data.password) {
      this.cancelAutofillOffer({ notify: true, reason: 'secret-unavailable' });
      throw new Error('Не удалось прочитать пароль');
    }
    this.clearAutofillOffer();
    this.cancelAutofillProbes();
    tab.view.webContents.send('page:autofill-fill', {
      requestId: offer.requestId,
      username: data.username,
      password: data.password,
    });
    return true;
  }

  cancelAutofillOfferById(requestId) {
    const offer = this.autofillOffer;
    if (!offer || offer.requestId !== requestId) {
      return null;
    }
    const source = offer.source;
    this.cancelAutofillOffer({ notify: false, reason: 'canceled' });
    return { source };
  }

  focusAutofillPage() {
    this.endOverlay();
    const tab = this.activeTab();
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) {
      if (this.win && !this.win.isDestroyed()) {
        this.win.webContents.focus();
      }
      return false;
    }
    tab.view.webContents.focus();
    tab.view.webContents.send('page:autofill-focus');
    return true;
  }

  activateTab(tabId, { focus = true } = {}) {
    if (!this.tabs.has(tabId)) {
      return;
    }
    if (this.activeTabId !== tabId) {
      this.invalidateAutofill(this.activeTab(), 'tab-changed');
    }
    if (this.findTabId && this.findTabId !== tabId) {
      this.stopFindInPage();
    }
    const previous = this.activeTab();
    if (previous) {
      previous.lastActiveAt = Date.now();
      if (previous.id !== tabId) {
        this.exitPageFullscreen();
      }
    }
    this.activeTabId = tabId;
    const active = this.activeTab();
    if (active) {
      active.lastActiveAt = Date.now();
    }
    this.panel = active && active.internal && active.internal !== 'newtab' ? active.internal : null;
    this.showActiveView();
    if (focus && active && active.view && !active.view.webContents.isDestroyed()) {
      active.view.webContents.focus();
    } else if (focus && this.win) {
      this.win.webContents.focus();
    }
    if (
      previous &&
      previous.id !== tabId &&
      this.appStore.settings.tabFreezeMinutes === -1
    ) {
      const timer = setTimeout(() => {
        this.freezeTab(previous, 'auto').catch(() => {});
      }, 1200);
      if (timer.unref) {
        timer.unref();
      }
    }
    this.pushState();
    this.saveWindowState(false);
  }

  addTab(options = {}) {
    const tab = this.createTabObject(options);
    if (options.index !== undefined && options.index >= 0 && options.index < this.tabs.size) {
      const entries = [...this.tabs.entries()];
      entries.splice(options.index, 0, [tab.id, tab]);
      this.tabs = new Map(entries);
    } else {
      this.tabs.set(tab.id, tab);
    }
    if (options.activate !== false) {
      this.activateTab(tab.id);
    } else {
      this.pushState();
      this.saveWindowState(false);
    }
    return tab;
  }

  newTab(url) {
    return this.addTab({ url: url || NEW_TAB_URL, activate: true });
  }

  closeTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return;
    }
    this.invalidateAutofill(tab, 'tab-closed');
    const wasActive = this.activeTabId === tabId;
    const orderBeforeClose = [...this.tabs.keys()];
    const closingIndex = orderBeforeClose.indexOf(tabId);
    if (!isNewTabUrl(tab.url)) {
      this.sessionStore.data.closedTabs.unshift({
        ...tabSnapshot(tab),
        closedAt: new Date().toISOString(),
      });
      this.sessionStore.data.closedTabs = this.sessionStore.data.closedTabs.slice(0, 25);
    }
    if (tab.view) {
      try {
        this.win.contentView.removeChildView(tab.view);
        tab.view.webContents.close({ waitForBeforeUnload: false });
      } catch {
        // Представление могло быть уже уничтожено.
      }
      tab.view = null;
    }
    this.tabs.delete(tabId);
    if (this.tabs.size === 0) {
      this.removeOnClose = true;
      this.saveWindowState(true);
      this.win.close();
      return;
    }
    if (wasActive) {
      const ids = [...this.tabs.keys()];
      const nextIndex = Math.min(closingIndex, ids.length - 1);
      const nextId = ids[nextIndex] || ids[0];
      this.activeTabId = nextId;
      this.showActiveView();
    }
    this.pushState();
    this.saveWindowState(false);
  }

  closeOtherTabs(tabId) {
    if (!this.tabs.has(tabId)) {
      return;
    }
    for (const id of [...this.tabs.keys()]) {
      if (id !== tabId) {
        this.closeTab(id);
      }
    }
    this.activateTab(tabId);
  }

  closeTabsToRight(tabId) {
    const order = [...this.tabs.keys()];
    const index = order.indexOf(tabId);
    if (index < 0) {
      return;
    }
    const closingIds = order
      .slice(index + 1)
      .filter((id) => {
        const tab = this.tabs.get(id);
        return Boolean(tab && !tab.pinned);
      });
    if (closingIds.length === 0) {
      return;
    }
    const activeWasClosed = closingIds.includes(this.activeTabId);
    for (const id of closingIds) {
      this.closeTab(id);
    }
    if (activeWasClosed && this.tabs.has(tabId)) {
      this.activateTab(tabId);
    }
  }

  reopenClosedTab() {
    const closed = this.sessionStore.data.closedTabs.shift();
    if (!closed) {
      this.notify('Нет закрытых вкладок для восстановления');
      return;
    }
    this.addTab({
      url: closed.url,
      title: closed.title,
      pinned: closed.pinned,
      groupId: closed.groupId,
      activate: true,
    });
  }

  duplicateTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return;
    }
    this.addTab({
      url: tab.url,
      title: tab.title,
      pinned: tab.pinned,
      groupId: tab.groupId,
      activate: true,
    });
  }

  sortPinnedTabs() {
    const pinned = [];
    const normal = [];
    for (const tab of this.tabs.values()) {
      if (tab.pinned) {
        tab.groupId = null;
        pinned.push(tab);
      } else {
        normal.push(tab);
      }
    }
    this.tabs = new Map([...pinned, ...normal].map((tab) => [tab.id, tab]));
  }

  togglePin(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) {
      return;
    }
    tab.pinned = !tab.pinned;
    if (tab.pinned) {
      tab.groupId = null;
    }
    this.sortPinnedTabs();
    this.pushState();
    this.saveWindowState(false);
  }

  reorderTabs(ids) {
    if (!Array.isArray(ids) || ids.length !== this.tabs.size) {
      return;
    }
    const next = new Map();
    for (const id of ids) {
      const tab = this.tabs.get(id);
      if (!tab || next.has(id)) {
        return;
      }
      next.set(id, tab);
    }
    this.tabs = next;
    this.sortPinnedTabs();
    this.pushState();
    this.saveWindowState(false);
  }

  createGroup(tabId, name, color) {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.pinned) {
      return null;
    }
    const group = {
      id: crypto.randomUUID(),
      name: String(name || 'Группа').trim().slice(0, 30) || 'Группа',
      color: validGroupColor(color),
    };
    this.groups.push(group);
    tab.groupId = group.id;
    this.pushState();
    this.saveWindowState(false);
    return group;
  }

  setTabGroup(tabId, groupId) {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.pinned) {
      return;
    }
    if (groupId && !this.groups.some((group) => group.id === groupId)) {
      return;
    }
    tab.groupId = groupId || null;
    this.pushState();
    this.saveWindowState(false);
  }

  updateGroup(groupId, patch) {
    const group = this.groups.find((item) => item.id === groupId);
    if (!group) {
      return;
    }
    if (patch.name !== undefined) {
      group.name = String(patch.name || '').trim().slice(0, 30) || group.name;
    }
    if (patch.color !== undefined) {
      group.color = validGroupColor(patch.color);
    }
    this.pushState();
    this.saveWindowState(false);
  }

  ungroup(groupId) {
    for (const tab of this.tabs.values()) {
      if (tab.groupId === groupId) {
        tab.groupId = null;
      }
    }
    this.groups = this.groups.filter((group) => group.id !== groupId);
    this.pushState();
    this.saveWindowState(false);
  }

  navigate(input) {
    const url = resolveInput(input, this.appStore.settings.searchEngine);
    if (!url) {
      this.notify('Этот адрес не поддерживается', 'error');
      return;
    }
    const internal = internalPageFromUrl(url);
    if (internal) {
      this.openInternal(internal, { inPlace: true });
      return;
    }
    this.navigateToUrl(url);
  }

  disposeView(tab) {
    if (!tab.view) {
      return;
    }
    this.invalidateAutofill(tab, 'view-disposed');
    try {
      this.win.contentView.removeChildView(tab.view);
      tab.view.webContents.close({ waitForBeforeUnload: false });
    } catch {
      // Представление могло быть уже уничтожено.
    }
    tab.view = null;
  }

  startFreezeTimer() {
    if (this.freezeTimer) {
      return;
    }
    this.freezeTimer = setInterval(() => {
      this.freezeIdleTabs().catch(() => {});
    }, FREEZE_TICK_MS);
    if (this.freezeTimer.unref) {
      this.freezeTimer.unref();
    }
  }

  stopFreezeTimer() {
    if (this.freezeTimer) {
      clearInterval(this.freezeTimer);
      this.freezeTimer = null;
    }
  }

  hasActiveDownloads() {
    if (!this.downloadManager) {
      return false;
    }
    try {
      return this.downloadManager
        .list(this.profile.id)
        .some((item) => item.state === 'progressing' || item.state === 'paused');
    } catch {
      return false;
    }
  }

  canFreezeTab(tab, reason) {
    if (!tab || tab.frozen) {
      return false;
    }
    if (tab.internal || isNewTabUrl(tab.url) || tab.error || tab.crashed) {
      return false;
    }
    if (tab.id === this.activeTabId || tab.id === this.findTabId) {
      return false;
    }
    if (!tab.view || tab.view.webContents.isDestroyed()) {
      return false;
    }
    if (tab.loading) {
      return false;
    }
    if (tab.formDirty) {
      return false;
    }
    if (tab.pinned && !this.appStore.settings.freezePinnedTabs) {
      return false;
    }
    if (freezeWhitelisted(tab.url, this.appStore.settings.freezeWhitelist || [])) {
      return false;
    }
    const contents = tab.view.webContents;
    if (contents.isCurrentlyAudible() || contents.isDevToolsOpened()) {
      return false;
    }
    if (this.hasActiveDownloads()) {
      return false;
    }
    if (reason !== 'manual') {
      const minutes = Number(this.appStore.settings.tabFreezeMinutes);
      if (!Number.isFinite(minutes) || minutes === 0) {
        return false;
      }
      if (minutes > 0 && Date.now() - tab.lastActiveAt < minutes * 60000) {
        return false;
      }
    }
    return true;
  }

  async freezeIdleTabs() {
    if (this.closed || this.overlayOpen || this.tabs.size < 2) {
      return;
    }
    const minutes = Number(this.appStore.settings.tabFreezeMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      return;
    }
    for (const tab of [...this.tabs.values()]) {
      if (!this.canFreezeTab(tab, 'auto')) {
        continue;
      }
      await this.freezeTab(tab, 'auto').catch(() => {});
    }
  }

  async freezeTab(tab, reason = 'auto') {
    if (!tab || tab.freezePending || tab.frozen) {
      return false;
    }
    if (!this.canFreezeTab(tab, reason)) {
      if (reason === 'manual' && tab && tab.formDirty) {
        this.notify('Вкладка с заполненной формой не заморожена');
      }
      return false;
    }
    tab.freezePending = true;
    try {
      const contents = tab.view.webContents;
      try {
        const scroll = await contents.executeJavaScript(
          'Math.max(0, Math.round(window.scrollY || 0))',
          true,
        );
        if (Number.isFinite(scroll)) {
          tab.scrollY = scroll;
        }
      } catch {
        // Позиция прокрутки не критична для заморозки.
      }
      if (!this.canFreezeTab(tab, reason)) {
        return false;
      }
      tab.navigation = readNavigation(contents);
      if (!tab.navigation) {
        return false;
      }
      this.disposeView(tab);
      tab.frozen = true;
      tab.loading = false;
      logEvent('tab-frozen', {
        profileId: this.profile.id,
        windowId: this.windowId,
        tabId: tab.id,
        reason,
      });
      this.pushState();
      this.saveWindowState(false);
      return true;
    } finally {
      tab.freezePending = false;
    }
  }

  openInternal(name, options = {}) {
    if (!INTERNAL_PAGES[name]) {
      return null;
    }
    const existing = [...this.tabs.values()].find(
      (tab) => tab.internal === name && tab.id !== this.activeTabId,
    );
    if (existing && !options.inPlace && !options.newTab) {
      this.activateTab(existing.id);
      return existing;
    }

    let tab = null;
    const active = this.activeTab();
    if (options.inPlace || (!options.newTab && active && active.internal === 'newtab')) {
      tab = active;
    }
    if (tab) {
      this.disposeView(tab);
      tab.internal = name;
      tab.url = internalPageUrl(name);
      tab.title = internalPageTitle(name);
      tab.favicon = null;
      tab.loading = false;
      tab.crashed = false;
      tab.error = null;
      tab.frozen = false;
      tab.formDirty = false;
      tab.navigation = null;
      tab.scrollY = 0;
    } else {
      tab = this.addTab({ internal: name, activate: true });
    }
    this.panel = name === 'newtab' ? null : name;
    this.showActiveView();
    this.pushState();
    this.saveWindowState(false);
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.focus();
    }
    return tab;
  }

  navigateToUrl(url) {
    const internal = internalPageFromUrl(url);
    if (internal) {
      this.openInternal(internal, { inPlace: true });
      return;
    }
    const safe = sanitizeExternalUrl(url);
    if (!safe) {
      this.notify('Этот адрес не поддерживается', 'error');
      return;
    }
    const tab = this.activeTab();
    if (!tab) {
      return;
    }
    tab.internal = null;
    tab.url = safe;
    tab.title = '';
    tab.loading = true;
    tab.crashed = false;
    tab.error = null;
    tab.frozen = false;
    tab.formDirty = false;
    tab.navigation = null;
    tab.scrollY = 0;
    const hadView = Boolean(tab.view);
    const view = this.ensureView(tab);
    this.panel = null;
    for (const item of this.tabs.values()) {
      if (item.view) {
        item.view.setVisible(false);
      }
    }
    view.setVisible(true);
    view.setBounds(this.viewBounds());
    if (hadView) {
      view.webContents.loadURL(safe).catch((error) => {
        if (!/ERR_ABORTED/.test(error.message)) {
          logEvent('tab-load-error', { url: safe, error: error.message });
        }
      });
    }
    view.webContents.focus();
    this.pushState();
    this.saveWindowState(false);
  }

  goBack() {
    const contents = this.activeTab()?.view?.webContents;
    if (contents && contents.navigationHistory.canGoBack()) {
      contents.navigationHistory.goBack();
    }
  }

  goForward() {
    const contents = this.activeTab()?.view?.webContents;
    if (contents && contents.navigationHistory.canGoForward()) {
      contents.navigationHistory.goForward();
    }
  }

  reload() {
    const tab = this.activeTab();
    if (tab?.error) {
      this.retryTab();
      return;
    }
    const contents = tab?.view?.webContents;
    if (contents) {
      contents.reload();
    }
  }

  hardReload() {
    const tab = this.activeTab();
    if (tab?.error) {
      this.retryTab();
      return;
    }
    const contents = tab?.view?.webContents;
    if (contents) {
      contents.reloadIgnoringCache();
    }
  }

  retryTab() {
    const tab = this.activeTab();
    if (!tab || tab.internal) {
      return false;
    }
    tab.error = null;
    tab.frozen = false;
    tab.navigation = null;
    tab.scrollY = 0;
    tab.loading = true;
    const hadView = Boolean(tab.view);
    const view = this.ensureView(tab);
    view.setVisible(true);
    view.setBounds(this.viewBounds());
    if (hadView) {
      view.webContents.loadURL(tab.url).catch((error) => {
        if (!/ERR_ABORTED/.test(error.message)) {
          logEvent('tab-load-error', { url: tab.url, error: error.message });
        }
      });
    }
    view.webContents.focus();
    this.pushState();
    this.saveWindowState(false);
    return true;
  }

  stop() {
    const contents = this.activeTab()?.view?.webContents;
    if (contents) {
      contents.stop();
    }
  }

  showFindBar() {
    this.withVisibleChrome(() => this.win.webContents.send('browser:open-find'));
  }

  findInPage(text, options = {}) {
    const tab = this.activeTab();
    const query = String(text || '').slice(0, 500);
    if (
      !tab ||
      this.panel ||
      !tab.view ||
      tab.view.webContents.isDestroyed() ||
      !query
    ) {
      return false;
    }
    this.findTabId = tab.id;
    tab.view.webContents.findInPage(query, {
      forward: options.forward !== false,
      findNext: Boolean(options.findNext),
    });
    return true;
  }

  stopFindInPage() {
    const tab = this.findTabId ? this.tabs.get(this.findTabId) : null;
    this.findTabId = null;
    if (tab?.view && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.stopFindInPage('clearSelection');
    }
  }

  setFindBarOpen(open) {
    this.findBarHeight = open ? FIND_BAR_HEIGHT : 0;
    this.layout();
  }

  zoomPage(direction) {
    const tab = this.activeTab();
    if (
      !tab ||
      this.panel ||
      !tab.view ||
      tab.view.webContents.isDestroyed()
    ) {
      this.notify('Масштаб доступен на веб-страницах');
      return false;
    }
    let index = ZOOM_STEPS.indexOf(clampZoom(tab.zoom));
    if (index < 0) {
      index = ZOOM_STEPS.indexOf(1);
    }
    if (direction === 'reset') {
      index = ZOOM_STEPS.indexOf(1);
    } else if (direction === 'in') {
      index = Math.min(ZOOM_STEPS.length - 1, index + 1);
    } else {
      index = Math.max(0, index - 1);
    }
    const zoom = ZOOM_STEPS[index];
    tab.zoom = zoom;
    tab.view.webContents.setZoomFactor(zoom);
    this.notify(`Масштаб ${Math.round(zoom * 100)}%`);
    this.scheduleSave();
    return true;
  }

  printPage() {
    if (!this.win || this.win.isDestroyed()) {
      return false;
    }
    const tab = this.activeTab();
    if (this.panel) {
      this.win.webContents.print({ printBackground: true });
      return true;
    }
    if (!tab?.view || tab.view.webContents.isDestroyed()) {
      this.notify('Печать доступна на веб-страницах');
      return false;
    }
    tab.view.webContents.print({ printBackground: true });
    return true;
  }

  toggleBookmarksBar() {
    this.appStore.update({
      bookmarksBar: !this.appStore.settings.bookmarksBar,
    });
    this.onBookmarksBarChange();
  }

  showBookmarkMenu(bookmarkId) {
    const item = this.bookmarkStore
      .list()
      .find((entry) => entry.id === bookmarkId);
    if (!item || !this.win || this.win.isDestroyed()) {
      return;
    }
    Menu.buildFromTemplate([
      {
        label: 'Открыть в новой вкладке',
        click: () => this.addTab({ url: item.url, activate: true }),
      },
      {
        label: 'Копировать адрес',
        click: () => clipboard.writeText(item.url),
      },
      { type: 'separator' },
      {
        label: 'Удалить закладку',
        click: () => {
          this.bookmarkStore.remove(item.id);
          this.pushState(true);
        },
      },
    ]).popup({ window: this.win });
  }

  selectTabByIndex(index) {
    const ids = [...this.tabs.keys()];
    if (ids.length === 0) {
      return;
    }
    const target = index < 0 ? ids[ids.length - 1] : ids[index];
    if (target) {
      this.activateTab(target);
    }
  }

  tabSiteKey(tab) {
    if (!tab || tab.internal || !/^https?:/i.test(tab.url)) {
      return null;
    }
    return siteKey(tab.url);
  }

  canBookmarkTab(tab) {
    return Boolean(tab && !tab.internal && /^https?:/i.test(tab.url));
  }

  bookmarkableTabs() {
    return [...this.tabs.values()].filter((tab) => this.canBookmarkTab(tab));
  }

  toggleTabBookmark(tab) {
    if (!this.canBookmarkTab(tab)) {
      this.notify('Эту страницу нельзя добавить в закладки');
      return false;
    }
    if (this.bookmarkStore.isBookmarked(tab.url)) {
      const existing = this.bookmarkStore.list().find((item) => item.url === tab.url);
      if (existing) {
        this.bookmarkStore.remove(existing.id);
      }
      this.notify('Удалено из закладок');
      this.pushState(true);
      return false;
    }
    this.bookmarkStore.add(tab.url, tab.title || tab.url);
    this.notify('Добавлено в закладки');
    this.pushState(true);
    return true;
  }

  saveWindowSitesToBookmarks() {
    let added = 0;
    for (const tab of this.bookmarkableTabs()) {
      if (this.bookmarkStore.isBookmarked(tab.url)) {
        continue;
      }
      this.bookmarkStore.add(tab.url, tab.title || tab.url);
      added += 1;
    }
    if (added === 0) {
      this.notify('Все открытые сайты уже в закладках');
    } else if (added === 1) {
      this.notify('Сохранён 1 сайт');
    } else {
      this.notify(`Сохранено сайтов: ${added}`);
    }
    this.pushState(true);
    return added;
  }

  toggleBookmark() {
    this.toggleTabBookmark(this.activeTab());
  }

  removeHistory(entryId) {
    this.historyStore.remove(entryId);
    this.pushState();
  }

  clearHistory() {
    this.historyStore.clear();
    this.pushState();
  }

  removeBookmark(bookmarkId) {
    this.bookmarkStore.remove(bookmarkId);
    this.pushState();
  }

  updateBookmark(bookmarkId, title) {
    this.bookmarkStore.update(bookmarkId, { title });
    this.pushState();
  }

  faviconForUrl(url) {
    try {
      const origin = new URL(url).origin;
      return this.faviconCache.get(origin) || null;
    } catch {
      return null;
    }
  }

  listShortcutItems() {
    const bookmarks = new Map(
      this.bookmarkStore.list().map((bookmark) => [bookmark.id, bookmark]),
    );
    return this.bookmarkStore
      .listShortcuts()
      .filter((shortcut) => bookmarks.has(shortcut.bookmarkId))
      .map((shortcut) => ({
        ...shortcut,
        title: shortcut.title || bookmarks.get(shortcut.bookmarkId).title || shortcut.url,
        favicon: this.faviconForUrl(shortcut.url),
      }));
  }

  addShortcut(bookmarkId) {
    this.bookmarkStore.addShortcut(bookmarkId);
    this.pushState(true);
    return this.getPanelData('bookmarks', '');
  }

  updateShortcut(shortcutId, title) {
    this.bookmarkStore.updateShortcut(shortcutId, { title });
    this.pushState(true);
    return this.getPanelData('bookmarks', '');
  }

  removeShortcut(shortcutId) {
    this.bookmarkStore.removeShortcut(shortcutId);
    this.pushState(true);
    this.notify('Убрано с быстрого доступа. Закладка сохранена');
    return this.getPanelData('bookmarks', '');
  }

  deleteShortcutBookmark(shortcutId) {
    const shortcut = this.bookmarkStore
      .listShortcuts()
      .find((item) => item.id === shortcutId);
    if (!shortcut) {
      throw new Error('Быстрая ссылка не найдена');
    }
    this.bookmarkStore.remove(shortcut.bookmarkId);
    this.pushState(true);
    this.notify('Закладка удалена');
    return this.getPanelData('bookmarks', '');
  }

  showShortcutMenu(shortcutId) {
    const shortcut = this.listShortcutItems().find((item) => item.id === shortcutId);
    if (!shortcut || !this.win || this.win.isDestroyed()) {
      return;
    }
    Menu.buildFromTemplate([
      {
        label: 'Открыть в новой вкладке',
        click: () => this.addTab({ url: shortcut.url, activate: true }),
      },
      {
        label: 'Изменить название',
        click: () => {
          if (this.win && !this.win.isDestroyed()) {
            this.win.webContents.send('browser:edit-shortcut', { id: shortcut.id });
          }
        },
      },
      {
        label: 'Копировать адрес',
        click: () => clipboard.writeText(shortcut.url),
      },
      { type: 'separator' },
      {
        label: 'Убрать с быстрого доступа',
        click: () => this.removeShortcut(shortcut.id),
      },
      {
        label: 'Удалить закладку',
        click: () => this.deleteShortcutBookmark(shortcut.id),
      },
    ]).popup({ window: this.win });
  }

  downloadAction(recordId, action) {
    if (action === 'pause') {
      this.downloadManager.pause(this.profile.id, recordId);
    } else if (action === 'resume') {
      this.downloadManager.resume(this.profile.id, recordId);
    } else if (action === 'cancel') {
      this.downloadManager.cancel(this.profile.id, recordId);
    } else if (action === 'remove') {
      this.downloadManager.remove(this.profile.id, recordId);
    } else if (action === 'open') {
      this.downloadManager.open(recordId, this.profile.id);
    } else if (action === 'show') {
      this.downloadManager.showInFolder(recordId, this.profile.id);
    }
    this.pushState();
  }

  clearDownloads() {
    this.downloadManager.clearCompleted(this.profile.id);
    this.pushState();
  }

  openPanel(name) {
    const allowed = [
      'history',
      'bookmarks',
      'downloads',
      'extensions',
      'passwords',
      'settings',
      'burn',
      'about',
    ];
    if (!allowed.includes(name)) {
      return null;
    }
    return this.openInternal(name);
  }

  closePanel() {
    const active = this.activeTab();
    if (active && active.internal && active.internal !== 'newtab') {
      this.closeTab(active.id);
      return;
    }
    this.panel = null;
    this.showActiveView();
    this.pushState();
  }

  tabMuted(tab) {
    return Boolean(tab && tab.muted);
  }

  setTabMuted(tab, muted) {
    if (!tab) {
      return false;
    }
    const next = Boolean(muted);
    const changed = Boolean(tab.muted) !== next;
    tab.muted = next;
    const view = tab.view;
    if (view && this.canUseView(tab, view)) {
      try {
        view.webContents.setAudioMuted(next);
      } catch {
        // Представление могло закрыться между проверкой и записью.
      }
    }
    if (changed) {
      this.notify(next ? 'Звук вкладки выключен' : 'Звук вкладки включён');
      this.pushState(true);
      this.saveWindowState(false);
    }
    return next;
  }

  toggleTabMuted(tab) {
    return this.setTabMuted(tab, !this.tabMuted(tab));
  }

  toggleTabFireproof(tab, { allowEphemeral = false, immediate = true } = {}) {
    const key = this.tabSiteKey(tab);
    if (!key) {
      this.notify('Сейчас открыта не страница сайта');
      return false;
    }
    if (!allowEphemeral && this.runtime.ephemeral) {
      this.notify('В приватном окне огнеупорность не сохраняется');
      return false;
    }
    const sites = new Set(this.profile.fireproofSites || []);
    if (sites.has(key)) {
      sites.delete(key);
      this.notify('Сайт убран из огнеупорных');
    } else {
      sites.add(key);
      this.notify('Сайт станет огнеупорным');
    }
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      fireproofSites: [...sites],
    });
    this.pushState(immediate);
    this.onChange();
    return sites.has(key);
  }

  toggleFireproof() {
    return this.toggleTabFireproof(this.activeTab(), { allowEphemeral: true, immediate: false });
  }

  addFireproofSite(input) {
    const key = siteKey(input);
    if (!key) {
      throw new Error('Укажите адрес сайта');
    }
    const sites = new Set(this.profile.fireproofSites || []);
    sites.add(key);
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      fireproofSites: [...sites],
    });
    this.pushState();
    this.onChange();
    return key;
  }

  removeFireproofSite(site) {
    const key = siteKey(site);
    if (!key) {
      throw new Error('Сайт не найден');
    }
    const sites = new Set(this.profile.fireproofSites || []);
    sites.delete(key);
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      fireproofSites: [...sites],
    });
    this.pushState();
    this.onChange();
  }

  dismissFireproofPrompt() {
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      fireproofPromptDismissed: true,
    });
    this.pushState();
    this.onChange();
  }

  setProfileType(type) {
    const next = type === 'burn' ? 'burn' : 'normal';
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      type: next,
      burnPending: next === 'burn',
    });
    this.pushState();
    this.onChange();
  }

  setSharedPasswords(value) {
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      sharedPasswords: Boolean(value),
    });
    if (!value) {
      this.cancelAutofillOffer({
        notify: true,
        reason: 'shared-passwords-disabled',
      });
    }
    this.pushState();
    this.onChange();
  }

  promptPassword(credentials) {
    if (!this.win || this.win.isDestroyed() || !this.chromeReady) {
      return;
    }
    this.win.webContents.send('browser:password-prompt', credentials);
  }

  async burnData(period) {
    const periods = {
      '15m': 15 * 60 * 1000,
      '1h': 60 * 60 * 1000,
      '24h': 24 * 60 * 60 * 1000,
    };
    const since =
      period === 'all' || !periods[period]
        ? null
        : new Date(Date.now() - periods[period]).toISOString();
    await burnProfileData({
      runtime: this.runtime,
      profile: this.profile,
      downloadManager: this.downloadManager,
      since,
      resetSession: false,
    });
    this.profile = this.runtime.profileStore.get(this.profile.id);
    const sites = new Set(
      (this.profile.fireproofSites || []).map((item) => siteKey(item)).filter(Boolean),
    );
    for (const tab of [...this.tabs.values()]) {
      const key = /^https?:/i.test(tab.url) ? siteKey(tab.url) : null;
      if (key && sites.has(key)) {
        continue;
      }
      if (tab.view) {
        this.disposeView(tab);
      }
      this.tabs.delete(tab.id);
    }
    this.panel = null;
    this.addTab({ internal: 'newtab', activate: true });
    this.notify('Данные удалены');
    this.onChange();
  }

  focusAddressBar() {
    this.withVisibleChrome(() => {
      this.win.webContents.focus();
      this.win.webContents.send('browser:focus-address');
    });
  }

  exitPageFullscreen() {
    const contents = this.fullscreenPage;
    if (!contents || contents.isDestroyed()) {
      return null;
    }
    return contents.executeJavaScriptInIsolatedWorld(1001, [
      { code: 'document.fullscreenElement ? document.exitFullscreen() : undefined' },
    ]).catch(() => {});
  }

  toggleFullscreen() {
    if (this.exitPageFullscreen()) {
      return;
    }
    if (this.win && !this.win.isDestroyed()) {
      this.win.setFullScreen(!this.win.isFullScreen());
    }
  }

  async withVisibleChrome(action) {
    const exitingPage = this.exitPageFullscreen();
    if (exitingPage) {
      await exitingPage;
    }
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    if (this.win.isFullScreen()) {
      this.win.once('leave-full-screen', () => {
        this.pushState(true);
        action();
      });
      this.win.setFullScreen(false);
      return;
    }
    action();
  }

  openManager() {
    this.onOpenManager();
  }

  newWindow() {
    this.onNewWindow();
  }

  closeProfile() {
    this.onCloseProfile();
  }

  quit() {
    this.onQuit();
  }

  copyUrl() {
    const tab = this.activeTab();
    if (tab && tab.url) {
      clipboard.writeText(tab.url);
      this.notify('Адрес скопирован');
    }
  }

  openExternal(url) {
    const safe = sanitizeExternalUrl(url);
    if (safe) {
      shell.openExternal(safe);
    }
  }

  effectiveDark() {
    return themeStore.effectiveDark(this.appStore.settings, this.darkTheme);
  }

  setDarkTheme(dark) {
    if (this.darkTheme === dark) {
      return;
    }
    this.darkTheme = dark;
    this.applyTheme();
  }

  notify(message, type = 'info') {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    try {
      if (!this.toastWindow) {
        this.toastWindow = new ToastWindow(this.win);
      }
      this.toastWindow.show(message, type, this.effectiveDark(), this.currentTokens());
    } catch {
      this.win.webContents.send('browser:toast', { message, type });
    }
  }

  showTabContextMenu(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab || !this.win || this.win.isDestroyed()) {
      return;
    }
    const site = this.tabSiteKey(tab);
    const canBookmark = this.canBookmarkTab(tab);
    const bookmarked = Boolean(canBookmark && this.bookmarkStore.isBookmarked(tab.url));
    const fireproof = Boolean(
      site && !this.runtime.ephemeral && (this.profile.fireproofSites || []).includes(site),
    );
    const muted = this.tabMuted(tab);
    const canMute = !tab.internal;
    const order = [...this.tabs.keys()];
    const index = order.indexOf(tabId);
    const normalTabsToRight = order
      .slice(index + 1)
      .filter((id) => {
        const entry = this.tabs.get(id);
        return Boolean(entry && !entry.pinned);
      }).length;
    const groupItems = this.groups.map((group) => ({
      label: group.name,
      type: 'radio',
      checked: tab.groupId === group.id,
      click: () => this.setTabGroup(tabId, group.id),
    }));
    const groupSubmenu = [
      ...groupItems,
      ...(groupItems.length ? [{ type: 'separator' }] : []),
      {
        label: 'Создать группу',
        icon: tabMenuIcon('plus'),
        enabled: !tab.pinned,
        click: () => {
          const group = this.createGroup(
            tabId,
            `Группа ${this.groups.length + 1}`,
            GROUP_COLORS[this.groups.length % GROUP_COLORS.length],
          );
          if (group && this.win && !this.win.isDestroyed()) {
            this.win.webContents.send('browser:edit-group', { groupId: group.id });
          }
        },
      },
      {
        label: 'Убрать из группы',
        icon: tabMenuIcon('minus'),
        enabled: Boolean(tab.groupId),
        click: () => this.setTabGroup(tabId, null),
      },
    ];
    const template = [
      {
        label: 'Новая вкладка',
        icon: tabMenuIcon('plus'),
        click: () => this.addTab({ activate: true }),
      },
      {
        label: 'Дублировать вкладку',
        icon: tabMenuIcon('copy'),
        click: () => this.duplicateTab(tabId),
      },
      {
        label: tab.frozen ? 'Разморозить вкладку' : 'Заморозить вкладку',
        icon: tabMenuIcon(tab.frozen ? 'play' : 'pause'),
        enabled: Boolean(tab.internal) === false && (tab.frozen || tab.id !== this.activeTabId),
        click: () => {
          if (tab.frozen) {
            this.activateTab(tabId);
          } else {
            this.freezeTab(tab, 'manual').catch(() => {});
          }
        },
      },
      {
        label: tab.pinned ? 'Открепить вкладку' : 'Закрепить вкладку',
        icon: tabMenuIcon('pin'),
        click: () => this.togglePin(tabId),
      },
      {
        label: muted ? 'Включить звук вкладки' : 'Выключить звук вкладки',
        icon: tabMenuIcon(muted ? 'volume-up' : 'volume-off'),
        enabled: canMute || muted,
        click: () => this.toggleTabMuted(tab),
      },
      { type: 'separator' },
      {
        label: 'Добавить в группу',
        icon: tabMenuIcon('folder'),
        submenu: groupSubmenu,
      },
      { type: 'separator' },
      {
        label: bookmarked ? 'Удалить из закладок' : 'Добавить в закладки',
        icon: tabMenuIcon('bookmark'),
        enabled: canBookmark,
        click: () => this.toggleTabBookmark(tab),
      },
      {
        label: fireproof ? 'Убрать из огнеупорных' : 'Сделать сайт огнеупорным',
        icon: tabMenuIcon('shieldFire'),
        enabled: Boolean(site) && !this.runtime.ephemeral,
        click: () => this.toggleTabFireproof(tab),
      },
      {
        label: 'Сохранить все сайты окна в закладки',
        icon: tabMenuIcon('window'),
        enabled: this.bookmarkableTabs().length > 0,
        click: () => this.saveWindowSitesToBookmarks(),
      },
      { type: 'separator' },
      {
        label: 'Закрыть вкладку',
        icon: tabMenuIcon('close'),
        click: () => this.closeTab(tabId),
      },
      {
        label: 'Закрыть другие вкладки',
        icon: tabMenuIcon('close'),
        enabled: this.tabs.size > 1,
        click: () => this.closeOtherTabs(tabId),
      },
      {
        label: 'Закрыть обычные вкладки справа',
        icon: tabMenuIcon('close'),
        enabled: normalTabsToRight > 0,
        click: () => this.closeTabsToRight(tabId),
      },
      { type: 'separator' },
      {
        label: 'Восстановить закрытую вкладку',
        icon: tabMenuIcon('history'),
        enabled: this.sessionStore.data.closedTabs.length > 0,
        click: () => this.reopenClosedTab(),
      },
    ];
    Menu.buildFromTemplate(template).popup({ window: this.win });
  }

  showPageContextMenu(tab, params) {
    const template = [];
    const link = sanitizeExternalUrl(params.linkURL);
    if (link) {
      const otherProfiles = this.runtime.profileStore
        .list()
        .filter((profile) => profile.id !== this.profile.id);
      const openInProfile =
        otherProfiles.length > 0
          ? {
              label: 'Открыть в профиле',
              submenu: otherProfiles.map((profile) => ({
                label: profile.name,
                click: () => this.onOpenInProfile(profile.id, link),
              })),
            }
          : null;
      template.push(
        {
          label: 'Открыть ссылку в новой вкладке',
          click: () => this.addTab({ url: link, activate: true }),
        },
        ...(openInProfile ? [openInProfile] : []),
        {
          label: 'Копировать адрес ссылки',
          click: () => clipboard.writeText(link),
        },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      template.push(
        { role: 'cut', label: 'Вырезать' },
        { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' },
        { role: 'selectAll', label: 'Выделить всё' },
      );
    } else if (params.selectionText) {
      template.push({ role: 'copy', label: 'Копировать' });
    }
    if (template.length) {
      template.push({ type: 'separator' });
    }
    template.push(
      {
        label: 'Назад',
        enabled: Boolean(tab.view && tab.view.webContents.navigationHistory.canGoBack()),
        click: () => this.goBack(),
      },
      {
        label: 'Вперёд',
        enabled: Boolean(tab.view && tab.view.webContents.navigationHistory.canGoForward()),
        click: () => this.goForward(),
      },
      { label: 'Обновить', click: () => this.reload() },
      { type: 'separator' },
      { label: 'Копировать адрес страницы', click: () => this.copyUrl() },
    );
    Menu.buildFromTemplate(template).popup({ window: this.win });
  }

  async setPermission(permission, value) {
    if (!['camera', 'microphone', 'geolocation', 'notifications'].includes(permission)) {
      throw new Error('Неизвестное разрешение');
    }
    if (!['ask', 'allow', 'block'].includes(value)) {
      throw new Error('Неизвестное значение разрешения');
    }
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      permissions: { [permission]: value },
    });
    this.pushState();
    this.onChange();
  }

  async setBlockThirdPartyCookies(value) {
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      blockThirdPartyCookies: Boolean(value),
    });
    this.pushState();
    this.onChange();
  }

  async resetPermissionDecisions() {
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      permissionDecisions: {},
    });
    this.pushState();
    this.notify('Решения для сайтов сброшены');
  }

  async clearSiteData(scope) {
    const session = this.runtime.session;
    if (scope === 'site') {
      const tab = this.activeTab();
      const origin = tab ? getOrigin(tab.url) : null;
      if (!origin) {
        throw new Error('Сейчас открыта не страница сайта');
      }
      await session.clearStorageData({ origin, storages: STORAGE_TYPES });
      try {
        const cookies = await session.cookies.get({ url: origin });
        for (const cookie of cookies) {
          const host = String(cookie.domain || '').replace(/^\./, '');
          const cookieUrl = `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`;
          await session.cookies.remove(cookieUrl, cookie.name);
        }
      } catch {
        // Cookies могли быть уже очищены вместе с хранилищем.
      }
      const decisions = { ...(this.profile.permissionDecisions || {}) };
      delete decisions[origin];
      this.profile = this.runtime.profileStore.update(this.profile.id, {
        permissionDecisions: decisions,
      });
      this.reload();
      this.notify(`Данные сайта ${origin} очищены`);
    } else {
      await session.clearStorageData({ storages: STORAGE_TYPES });
      await session.clearCache();
      await session.clearAuthCache();
      this.reload();
      this.notify('Данные профиля очищены');
    }
    this.pushState();
    this.onChange();
  }

  refreshProfile() {
    try {
      this.profile = this.runtime.profileStore.get(this.profile.id);
      this.pushState();
    } catch {
      // Профиль мог быть уже удалён вместе с окном.
    }
  }

  refreshAdblock(profileChanged = false) {
    if (profileChanged) {
      try {
        this.profile = this.runtime.profileStore.get(this.profile.id);
      } catch {
        return;
      }
    }
    for (const tab of this.tabs.values()) {
      const contents = tab.view && tab.view.webContents;
      if (!contents || contents.isDestroyed()) {
        continue;
      }
      this.applyAdblockCosmetics(tab, contents);
    }
    this.pushState();
  }

  getRecentData() {
    return {
      history: this.historyStore.recent(6),
      bookmarks: this.bookmarkStore.list().slice(0, 4),
    };
  }

  suggest(query) {
    const text = String(query || '').trim().slice(0, 200);
    const seen = new Set();
    const items = [];
    for (const extension of this.extensionManager.suggest(this.profile.id, text)) {
      if (items.length >= 4) {
        break;
      }
      items.push(extension);
    }
    const push = (entry, type, title) => {
      const safe = sanitizeExternalUrl(entry && entry.url);
      if (!safe || seen.has(safe) || items.length >= 8) {
        return;
      }
      seen.add(safe);
      items.push({
        url: safe,
        title: String(title || entry.title || safe).slice(0, 200),
        type,
      });
    };
    for (const entry of this.historyStore.list(text, 20)) {
      if (items.length >= 5) {
        break;
      }
      push(entry, 'history');
    }
    for (const entry of this.bookmarkStore.list(text)) {
      if (items.length >= 8) {
        break;
      }
      push(entry, 'bookmark');
    }
    if (text) {
      const target = resolveInput(text, this.appStore.settings.searchEngine);
      if (target && !seen.has(target)) {
        const looksLikeAddress =
          /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ||
          /^[^\s/]+\.[^\s/]{2,}/.test(text) ||
          /^localhost(:\d+)?(\/|$)/i.test(text);
        items.push({
          url: target,
          title: looksLikeAddress ? `Открыть ${text}` : `Искать «${text}»`,
          type: looksLikeAddress ? 'url' : 'search',
        });
      }
    }
    return items.slice(0, 8);
  }

  applyAdblockCosmetics(tab, contents) {
    if (!this.adblockService || !contents || contents.isDestroyed()) {
      return;
    }
    let url = tab.url;
    try {
      url = contents.getURL() || url;
    } catch {
      // webContents мог быть уничтожен во время загрузки.
    }
    if (!/^https?:/i.test(url || '')) {
      return;
    }
    this.adblockService
      .applyCosmetics(this.profile, contents, url)
      .catch(() => {});
  }

  adblockSnapshot() {
    const active = this.activeTab();
    const activeWeb = active && /^https?:/i.test(active.url || '');
    const snapshotUrl = activeWeb ? active.url : this.lastSiteUrl || '';
    const site = /^https?:/i.test(snapshotUrl) ? siteKey(snapshotUrl) : null;
    const exceptions = Array.isArray(this.profile.adblockExceptions)
      ? [...this.profile.adblockExceptions]
      : [];
    const engine = this.adblockService
      ? this.adblockService.status()
      : {
          available: false,
          engine: 'Ghostery Adblocker',
          version: '',
          networkRules: 0,
          cosmeticRules: 0,
          error: 'Движок блокировки не инициализирован',
        };
    return {
      enabled: this.appStore.settings.adblockEnabled !== false,
      available: Boolean(engine.available),
      engine: 'Ghostery Adblocker',
      version: engine.version || '',
      networkRules: engine.networkRules || 0,
      cosmeticRules: engine.cosmeticRules || 0,
      engineError: engine.error || null,
      exceptions,
      currentSite: site,
      currentException: Boolean(site && exceptions.includes(site)),
      blocked: Number(active && active.adblockBlocked) || 0,
      youtubeNote:
        'YouTube показывает рекламу с того же домена, что и видео. Сетевые правила не могут надёжно отличить её от обычных запросов, а обход встроенной защиты YouTube Cerberus не делает.',
    };
  }

  setAdblockEnabled(value) {
    this.appStore.update({ adblockEnabled: Boolean(value) });
    this.pushState();
    this.onChange();
    this.onGlobalAdblockChange();
    this.notify(
      value
        ? 'Блокировка рекламы и трекеров включена'
        : 'Блокировка рекламы и трекеров отключена',
    );
  }

  setAdblockException(site, value) {
    const active = this.activeTab();
    const activeWeb = active && /^https?:/i.test(active.url || '');
    const fallbackUrl = activeWeb ? active.url : this.lastSiteUrl || '';
    const target =
      site || (/^https?:/i.test(fallbackUrl) ? siteKey(fallbackUrl) : null);
    if (!target) {
      throw new Error('Сейчас открыта не страница сайта');
    }
    const exceptions = new Set(this.profile.adblockExceptions || []);
    if (value) {
      exceptions.add(target);
    } else {
      exceptions.delete(target);
    }
    this.profile = this.runtime.profileStore.update(this.profile.id, {
      adblockExceptions: [...exceptions],
    });
    this.pushState();
    this.onChange();
    this.onGlobalAdblockChange(this.profile.id);
    if (activeWeb && siteKey(active.url) === target) {
      this.reload();
    }
    this.notify(
      value
        ? `Блокировка отключена на ${target}`
        : `Блокировка включена на ${target}`,
    );
    return this.getPanelData('settings', '');
  }

  getPanelData(panel, query = '') {
    if (panel === 'history') {
      return {
        items: this.historyStore.list(query, 500),
        total: this.historyStore.list('', 5000).length,
      };
    }
    if (panel === 'bookmarks') {
      return {
        items: this.bookmarkStore.list(query),
        shortcuts: this.listShortcutItems(),
      };
    }
    if (panel === 'downloads') {
      return { items: this.downloadManager.list(this.profile.id) };
    }
    if (panel === 'extensions') {
      return {
        installed: this.extensionManager.profileList(this.profile.id),
        shared: this.extensionManager.sharedList(),
        adblock: this.adblockSnapshot(),
        profiles: this.runtime.profileStore.list().map((profile) => ({
          id: profile.id,
          name: profile.name,
          color: profile.color,
        })),
      };
    }
    if (panel === 'settings' || panel === 'burn') {
      return {
        profile: {
          id: this.profile.id,
          name: this.profile.name,
          color: this.profile.color,
          icon: this.profile.icon,
          type: this.profile.type,
          sharedPasswords: this.profile.sharedPasswords,
        },
        permissions: permissionSummary(this.profile),
        permissionDecisionCount: Object.keys(this.profile.permissionDecisions || {}).length,
        blockThirdPartyCookies: this.profile.blockThirdPartyCookies,
        theme: this.appStore.settings.theme,
        accent: this.appStore.settings.accent,
        palette: this.appStore.settings.palette,
        iconPack: this.appStore.settings.iconPack,
        customTheme: this.appStore.settings.customTheme,
        themes: themeStore.list(),
        palettes: themeStore.palettes(),
        iconPacks: themeStore.listIconPacks(),
        iconPackData: themeStore.activeIconPack(this.appStore.settings),
        baseThemes: themeStore.baseThemes(),
        dark: this.effectiveDark(),
        iconScale: this.appStore.settings.iconScale,
        animations: this.appStore.settings.animations !== false,
        tabIcons: this.appStore.settings.tabIcons !== false,
        searchEngine: this.appStore.settings.searchEngine,
        bookmarksBar: Boolean(this.appStore.settings.bookmarksBar),
        tabFreezeMinutes: this.appStore.settings.tabFreezeMinutes,
        freezePinnedTabs: Boolean(this.appStore.settings.freezePinnedTabs),
        freezeWhitelist: [...(this.appStore.settings.freezeWhitelist || [])],
        dataPath: this.dataDir,
        fireproofSites: [...(this.profile.fireproofSites || [])].sort((left, right) =>
          left.localeCompare(right, 'ru'),
        ),
        adblock: this.adblockSnapshot(),
      };
    }
    if (panel === 'passwords') {
      const enabled = this.profile.sharedPasswords !== false;
      return {
        enabled,
        items: enabled && this.passwordVault ? this.passwordVault.list() : [],
      };
    }
    if (panel === 'about') {
      return {
        profile: {
          id: this.profile.id,
          name: this.profile.name,
          color: this.profile.color,
          icon: this.profile.icon,
          type: this.profile.type,
        },
        dataPath: this.dataDir,
        versions: {
          app: require('../../package.json').version,
          electron: process.versions.electron,
          chromium: process.versions.chrome,
          node: process.versions.node,
          v8: process.versions.v8,
        },
      };
    }
    return {};
  }

  async installExtension(kind) {
    let sourcePath = null;
    if (kind === 'folder') {
      const result = await dialog.showOpenDialog(this.win, {
        title: 'Выберите папку с расширением',
        properties: ['openDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) {
        return null;
      }
      sourcePath = result.filePaths[0];
    } else if (kind === 'file') {
      const result = await dialog.showOpenDialog(this.win, {
        title: 'Выберите файл расширения',
        properties: ['openFile'],
        filters: [{ name: 'Расширения', extensions: ['zip', 'crx'] }],
      });
      if (result.canceled || !result.filePaths[0]) {
        return null;
      }
      sourcePath = result.filePaths[0];
    } else {
      throw new Error('Неизвестный способ установки');
    }
    const record = await this.extensionManager.installForProfile(this.profile.id, sourcePath);
    this.refreshProfile();
    this.notify(`Расширение «${record.name}» установлено`);
    this.pushState();
    return record;
  }

  async installExtensionFromStore(storeInput) {
    const record = await this.extensionManager.installFromStore(storeInput, this.profile.id);
    this.refreshProfile();
    this.notify(`Расширение «${record.name}» установлено`);
    this.pushState();
    return record;
  }

  async applyExtensionToAll(extensionId) {
    let record = this.profile.extensions.find((item) => item.id === extensionId);
    if (!record) {
      record = this.extensionManager.getShared(extensionId);
    }
    if (!record) {
      throw new Error('Расширение не найдено');
    }
    this.extensionManager.upsertShared(record);
    const profiles = this.runtime.profileStore.list().map((profile) => profile.id);
    const results = await this.extensionManager.applyShared(extensionId, profiles);
    this.refreshProfile();
    this.pushState();
    return results;
  }

  async toggleExtension(extensionId, enabled) {
    await this.extensionManager.toggle(this.profile.id, extensionId, enabled);
    this.refreshProfile();
    this.pushState();
  }

  async removeExtension(extensionId) {
    await this.extensionManager.removeFromProfile(this.profile.id, extensionId);
    this.refreshProfile();
    this.pushState();
  }

  async retryExtension(extensionId) {
    await this.extensionManager.retry(this.profile.id, extensionId);
    this.refreshProfile();
    this.pushState();
  }

  async updateSharedExtensionFromFile(extensionId) {
    const result = await dialog.showOpenDialog(this.win, {
      title: 'Выберите новую версию расширения',
      properties: ['openFile'],
      filters: [{ name: 'Расширения', extensions: ['zip', 'crx'] }],
    });
    if (result.canceled || !result.filePaths[0]) {
      return null;
    }
    const results = await this.extensionManager.updateShared(
      extensionId,
      result.filePaths[0],
    );
    this.refreshProfile();
    this.pushState();
    return results;
  }

  async refreshSharedFromStore(extensionId) {
    const results = await this.extensionManager.refreshFromStore(extensionId);
    this.refreshProfile();
    this.pushState();
    return results;
  }

  async removeSharedExtension(extensionId) {
    this.extensionManager.removeShared(extensionId);
    this.refreshProfile();
    this.pushState();
  }

  pinExtension(extensionId) {
    this.refreshProfile();
    const pinned = this.extensionManager.pin(this.profile.id, extensionId);
    this.pushState();
    const item = pinned.find((extension) => extension.id === extensionId);
    if (item) {
      this.notify(`Расширение «${item.name}» закреплено`);
    }
    return item || null;
  }

  unpinExtension(extensionId) {
    this.refreshProfile();
    const record = this.profile.extensions.find((item) => item.id === extensionId);
    this.extensionManager.unpin(this.profile.id, extensionId);
    this.pushState();
    if (record) {
      this.notify(`Расширение «${record.name}» откреплено`);
    }
    return null;
  }

  async launchExtension(extensionId, anchor) {
    this.refreshProfile();
    const info = this.extensionManager.launchInfo(this.profile.id, extensionId);
    if (!info.canLaunch) {
      throw new Error(info.reason || 'Запуск расширения недоступен');
    }
    await this.extensionManager.ensureLoaded(this.profile.id, extensionId);
    this.refreshProfile();
    const confirmed = this.extensionManager.launchInfo(this.profile.id, extensionId);
    if (!confirmed.canLaunch) {
      throw new Error(confirmed.reason || 'Запуск расширения недоступен');
    }
    if (confirmed.kind === 'popup') {
      this.openExtensionWindow(confirmed.popupUrl, extensionId, {
        anchor,
        mode: 'popup',
        width: 400,
        height: 560,
        title: confirmed.record.name || 'Расширение',
      });
      return { kind: 'popup' };
    }
    this.openExtensionWindow(confirmed.optionsUrl, extensionId, {
      anchor,
      mode: 'options',
      width: 900,
      height: 680,
      title: `${confirmed.record.name || 'Расширение'} - настройки`,
    });
    if (confirmed.notice) {
      this.notify(confirmed.notice);
    }
    return { kind: 'options', notice: confirmed.notice || null };
  }

  extensionWindowBounds(anchor, width, height) {
    const content = this.win.getContentBounds();
    const display = screen.getDisplayMatching(content).workArea;
    const maxWidth = display.width - EXTENSION_WINDOW_MARGIN * 2;
    const maxHeight = display.height - EXTENSION_WINDOW_MARGIN * 2;
    const safeWidth = boundedExtensionDimension(
      width,
      400,
      EXTENSION_POPUP_MIN_WIDTH,
      Math.min(EXTENSION_POPUP_MAX_WIDTH, maxWidth),
    );
    const safeHeight = boundedExtensionDimension(
      height,
      560,
      EXTENSION_POPUP_MIN_HEIGHT,
      Math.min(EXTENSION_POPUP_MAX_HEIGHT, maxHeight),
    );
    const right =
      anchor && Number.isFinite(anchor.right)
        ? content.x + anchor.right
        : content.x + content.width - EXTENSION_WINDOW_GAP;
    const bottom =
      anchor && Number.isFinite(anchor.bottom)
        ? content.y + anchor.bottom
        : content.y + CHROME_HEIGHT;
    return clampExtensionWindowPosition(
      {
        x: Math.round(right - safeWidth),
        y: Math.round(bottom + EXTENSION_WINDOW_GAP),
        width: safeWidth,
        height: safeHeight,
      },
      display,
    );
  }

  async fitExtensionWindow(popup, options = {}) {
    if (!popup || popup.isDestroyed() || this.closed || !this.extensionWindows.has(popup)) {
      return;
    }
    const mode = options.mode === 'options' ? 'options' : 'popup';
    let measured = null;
    try {
      measured = await popup.webContents.executeJavaScript(MEASURE_EXTENSION_DOCUMENT, true);
    } catch {
      measured = null;
    }
    if (!popup || popup.isDestroyed() || this.closed || !this.extensionWindows.has(popup)) {
      return;
    }
    const requestedWidth = Number(options.width);
    const requestedHeight = Number(options.height);
    const measuredWidth = Number(measured && measured.width);
    const measuredHeight = Number(measured && measured.height);
    const hasWidth = Number.isFinite(measuredWidth) && measuredWidth > 0;
    const hasHeight = Number.isFinite(measuredHeight) && measuredHeight > 0;
    const fallbackWidth = mode === 'popup' ? EXTENSION_POPUP_FALLBACK_WIDTH : requestedWidth;
    const fallbackHeight =
      mode === 'popup' ? EXTENSION_POPUP_FALLBACK_HEIGHT : requestedHeight;
    const targetWidth = Math.max(
      Number.isFinite(requestedWidth) ? requestedWidth : 0,
      hasWidth ? measuredWidth : fallbackWidth,
    );
    const targetHeight = Math.max(
      Number.isFinite(requestedHeight) ? requestedHeight : 0,
      hasHeight ? measuredHeight : fallbackHeight,
    );
    this.resizeExtensionWindow(popup, targetWidth, targetHeight);
  }

  resizeExtensionWindow(popup, width, height) {
    if (!popup || popup.isDestroyed()) {
      return;
    }
    const previous = popup.getBounds();
    const workArea = screen.getDisplayMatching(previous).workArea;
    const contentBounds = popup.getContentBounds();
    const frameWidth = Math.max(0, previous.width - contentBounds.width);
    const frameHeight = Math.max(0, previous.height - contentBounds.height);
    const maxWidth = workArea.width - frameWidth - EXTENSION_WINDOW_MARGIN * 2;
    const maxHeight = workArea.height - frameHeight - EXTENSION_WINDOW_MARGIN * 2;
    const contentWidth = boundedExtensionDimension(
      width,
      EXTENSION_POPUP_FALLBACK_WIDTH,
      EXTENSION_POPUP_MIN_WIDTH,
      Math.min(EXTENSION_POPUP_MAX_WIDTH, maxWidth),
    );
    const contentHeight = boundedExtensionDimension(
      height,
      EXTENSION_POPUP_FALLBACK_HEIGHT,
      EXTENSION_POPUP_MIN_HEIGHT,
      Math.min(EXTENSION_POPUP_MAX_HEIGHT, maxHeight),
    );
    try {
      popup.setContentSize(contentWidth, contentHeight);
    } catch {
      return;
    }
    const next = popup.getBounds();
    const anchored = {
      x: previous.x + previous.width - next.width,
      y: previous.y,
      width: next.width,
      height: next.height,
    };
    const clamped = clampExtensionWindowPosition(anchored, workArea);
    if (clamped.x !== next.x || clamped.y !== next.y) {
      popup.setPosition(clamped.x, clamped.y);
    }
  }

  openExtensionWindow(url, extensionId, options = {}) {
    const validated = validateExtensionUrl(url, extensionId);
    if (!validated) {
      throw new Error('Некорректный адрес страницы расширения');
    }
    this.closeExtensionWindows();
    const mode = options.mode === 'options' ? 'options' : 'popup';
    const framed = mode === 'options';
    const width = Number(options.width) || (framed ? 900 : 400);
    const height = Number(options.height) || (framed ? 680 : 560);
    const bounds = this.extensionWindowBounds(options.anchor, width, height);
    const popup = new BrowserWindow({
      ...bounds,
      parent: this.win,
      show: false,
      frame: framed,
      resizable: true,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      autoHideMenuBar: true,
      minWidth: EXTENSION_POPUP_MIN_WIDTH,
      minHeight: EXTENSION_POPUP_MIN_HEIGHT,
      title: String(options.title || 'Расширение').slice(0, 120),
      backgroundColor: tokensToPalette(
        themeStore.tokensFor(this.appStore.settings, this.effectiveDark()),
      ).background,
      webPreferences: {
        session: this.runtime.session,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: true,
      },
    });
    this.extensionWindows.add(popup);
    popup.setMenuBarVisibility(false);
    const contents = popup.webContents;
    contents.setWindowOpenHandler(({ url: target }) => {
      const safe = sanitizeExternalUrl(target);
      if (safe) {
        this.newTab(safe);
      }
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, target) => {
      if (!validateExtensionUrl(target, extensionId)) {
        event.preventDefault();
        const safe = sanitizeExternalUrl(target);
        if (safe) {
          this.newTab(safe);
        }
      }
    });
    contents.on('will-redirect', (event, target) => {
      if (!validateExtensionUrl(target, extensionId)) {
        event.preventDefault();
      }
    });
    contents.on('render-process-gone', (_event, details) => {
      logEvent('extension-window-renderer-gone', {
        profileId: this.profile.id,
        windowId: this.windowId,
        extensionId,
        reason: details.reason,
      });
    });
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat || input.key !== 'Escape') {
        return;
      }
      if (input.alt || input.control || input.meta || input.shift) {
        return;
      }
      event.preventDefault();
      if (!popup.isDestroyed()) {
        popup.close();
      }
    });
    if (!framed) {
      popup.on('blur', () => {
        const timer = setTimeout(() => {
          if (popup.isDestroyed() || this.closed || !this.extensionWindows.has(popup)) {
            return;
          }
          if (popup.isFocused() || contents.isDevToolsOpened()) {
            return;
          }
          if (BrowserWindow.getFocusedWindow() !== this.win) {
            return;
          }
          popup.close();
        }, 120);
        if (timer.unref) {
          timer.unref();
        }
      });
    }
    contents.on('did-finish-load', () => {
      this.fitExtensionWindow(popup, { mode, width, height }).catch(() => {});
    });
    popup.once('ready-to-show', () => {
      if (!popup.isDestroyed()) {
        popup.show();
        popup.focus();
      }
    });
    popup.on('closed', () => {
      this.extensionWindows.delete(popup);
    });
    contents.loadURL(validated).catch((error) => {
      logEvent('extension-window-load-error', {
        profileId: this.profile.id,
        extensionId,
        url: validated,
        error: error.message,
      });
      if (!popup.isDestroyed()) {
        popup.destroy();
      }
    });
    logEvent('extension-window-open', {
      profileId: this.profile.id,
      extensionId,
      url: validated,
    });
    return popup;
  }

  closeExtensionWindows() {
    for (const popup of [...this.extensionWindows]) {
      if (!popup.isDestroyed()) {
        popup.destroy();
      }
    }
    this.extensionWindows.clear();
  }

  buildState() {
    const active = this.activeTab();
    const isNew = !active || active.internal === 'newtab';
    const panel = active && active.internal && active.internal !== 'newtab' ? active.internal : null;
    let canGoBack = false;
    let canGoForward = false;
    if (active && active.view && !active.view.webContents.isDestroyed()) {
      canGoBack = active.view.webContents.navigationHistory.canGoBack();
      canGoForward = active.view.webContents.navigationHistory.canGoForward();
    }
    const tabKey = active && /^https?:/i.test(active.url) ? siteKey(active.url) : null;
    const passwordSite = active ? passwordSiteForUrl(active.url) : null;
    const allBookmarks = this.bookmarkStore.list();
    return {
      profile: {
        id: this.profile.id,
        name: this.profile.name,
        color: this.profile.color,
        icon: this.profile.icon,
        type: this.profile.type,
        private: Boolean(this.runtime.ephemeral),
        sharedPasswords: this.profile.sharedPasswords !== false,
        fireproofCount: (this.profile.fireproofSites || []).length,
        fireproofPromptDismissed: Boolean(this.profile.fireproofPromptDismissed),
      },
      tabs: [...this.tabs.values()].map((tab) => ({
        id: tab.id,
        title:
          tab.title ||
          (tab.internal ? internalPageTitle(tab.internal) : isNewTabUrl(tab.url) ? 'Новая вкладка' : tab.url),
        url: tab.internal === 'newtab' ? '' : tab.url,
        internal: tab.internal || null,
        pinned: Boolean(tab.pinned),
        groupId: tab.groupId || null,
        favicon: tab.favicon || null,
        loading: Boolean(tab.loading),
        crashed: Boolean(tab.crashed),
        frozen: Boolean(tab.frozen),
        hasError: Boolean(tab.error),
        isNewTab: tab.internal === 'newtab' || isNewTabUrl(tab.url),
      })),
      activeTabId: this.activeTabId,
      groups: this.groups,
      url: isNew ? '' : active.url,
      title: active?.title || (isNew ? 'Новая вкладка' : ''),
      isNewTab: isNew,
      canGoBack,
      canGoForward,
      loading: Boolean(active?.loading),
      frozen: Boolean(active?.frozen),
      error: active?.error || null,
      secure: isNew || panel ? 'internal' : getSecurity(active?.url),
      bookmarked:
        !isNew && active && /^https?:/i.test(active.url)
          ? this.bookmarkStore.isBookmarked(active.url)
          : false,
      fireproof: Boolean(
        tabKey && (this.profile.fireproofSites || []).includes(tabKey),
      ),
      hasPassword: Boolean(
        passwordSite &&
          this.profile.sharedPasswords !== false &&
          this.passwordVault &&
          this.passwordVault.hasForSite(passwordSite),
      ),
      panel,
      theme: this.appStore.settings.theme,
      accent: this.appStore.settings.accent,
      palette: this.appStore.settings.palette,
      iconPack: this.appStore.settings.iconPack,
      customTheme: this.appStore.settings.customTheme,
      themes: themeStore.list(),
      palettes: themeStore.palettes(),
      iconPacks: themeStore.listIconPacks(),
      iconPackData: themeStore.activeIconPack(this.appStore.settings),
      baseThemes: themeStore.baseThemes(),
      tokens: this.currentTokens(),
      dark: this.effectiveDark(),
      iconScale: this.appStore.settings.iconScale,
      animations: this.appStore.settings.animations !== false,
      tabIcons: this.appStore.settings.tabIcons !== false,
      searchEngine: this.appStore.settings.searchEngine,
      blockThirdPartyCookies: this.profile.blockThirdPartyCookies,
      adblock: this.adblockSnapshot(),
      permissions: this.profile.permissions,
      extensionsCount: this.profile.extensions.filter((item) => item.enabled).length,
      extensionItems: this.extensionManager.profileList(this.profile.id),
      storeListing: (() => {
        const storeId = parseOfficialStoreId(active?.url);
        return storeId ? { id: storeId, url: active.url } : null;
      })(),
      downloadsActive: this.downloadManager
        .list(this.profile.id)
        .filter((item) => item.state === 'progressing' || item.state === 'paused').length,
      windowId: this.windowId,
      maximized: this.win && !this.win.isDestroyed() ? this.win.isMaximized() : false,
      fullscreen: this.win && !this.win.isDestroyed() ? this.win.isFullScreen() : false,
      closedTabsCount: this.sessionStore.data.closedTabs.length,
      recentHistory: this.historyStore.recent(6),
      recentBookmarks: allBookmarks.slice(0, 6),
      shortcutItems: this.listShortcutItems(),
      bookmarksBar: Boolean(this.appStore.settings.bookmarksBar),
      bookmarksBarItems: allBookmarks.slice(0, 100).map((item) => ({
        ...item,
        favicon: this.faviconForUrl(item.url),
      })),
      version: require('../../package.json').version,
    };
  }

  schedulePush() {
    if (this.pushTimer) {
      return;
    }
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      this.pushState();
    }, 25);
    if (this.pushTimer.unref) {
      this.pushTimer.unref();
    }
  }

  pushState(immediate = false) {
    if (!this.win || this.win.isDestroyed() || !this.chromeReady) {
      return;
    }
    if (immediate && this.pushTimer) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    this.win.webContents.send('browser:state', this.buildState());
  }

  scheduleSave() {
    if (this.saveTimer) {
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveWindowState(false);
    }, 300);
    if (this.saveTimer.unref) {
      this.saveTimer.unref();
    }
  }

  saveWindowState(cleanExit) {
    if (this.closed || !this.win || this.win.isDestroyed()) {
      return;
    }
    let bounds = this.initialState?.bounds || null;
    let maximized = false;
    try {
      maximized = this.win.isMaximized();
      bounds = this.win.getNormalBounds();
    } catch {
      // Окно могло быть уже уничтожено.
    }
    const entry = {
      id: this.windowId,
      bounds,
      maximized,
      tabs: [...this.tabs.values()].map(tabSnapshot),
      activeTabId: this.activeTabId,
      groups: this.groups,
    };
    const list = this.sessionStore.data.windows;
    const index = list.findIndex((item) => item.id === this.windowId);
    if (index >= 0) {
      list[index] = entry;
    } else {
      list.push(entry);
    }
    if (!this.sessionStore.data.lastActiveWindowId) {
      this.sessionStore.data.lastActiveWindowId = this.windowId;
    }
    this.sessionStore.scheduleSave(cleanExit);
  }

  closeForProfile() {
    if (this.closed) {
      return;
    }
    this.removeOnClose = false;
    this.allowClose = true;
    this.closePopups();
    this.saveWindowState(true);
    this.sessionStore.flush(true);
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
  }

  prepareQuit() {
    if (this.closed) {
      return;
    }
    this.removeOnClose = false;
    this.allowClose = true;
    this.closePopups();
    this.saveWindowState(true);
    this.sessionStore.flush(true);
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
  }

  focus() {
    if (this.win && !this.win.isDestroyed()) {
      if (this.win.isMinimized()) {
        this.win.restore();
      }
      this.win.show();
      this.win.focus();
      this.sessionStore.data.lastActiveWindowId = this.windowId;
      this.sessionStore.scheduleSave(false);
    }
  }

  currentTokens() {
    return themeStore.tokensFor(this.appStore.settings, this.effectiveDark());
  }

  applyTheme() {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    const palette = tokensToPalette(this.currentTokens());
    try {
      this.win.setBackgroundColor(palette.background);
      if (process.platform !== 'win32') {
        this.win.setTitleBarOverlay({
          color: palette.titleBar,
          symbolColor: palette.symbol,
          height: TAB_STRIP_HEIGHT,
        });
      }
      for (const popup of this.popups) {
        if (!popup.isDestroyed()) {
          popup.setBackgroundColor(palette.background);
        }
      }
      for (const popup of this.extensionWindows) {
        if (!popup.isDestroyed()) {
          popup.setBackgroundColor(palette.background);
        }
      }
    } catch {
      // Оформление окна может быть недоступно в полноэкранном режиме.
    }
    this.pushState();
  }

  cleanup() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.cancelAutofillOffer({ notify: false, reason: 'window-closed' });
    this.stopFreezeTimer();
    this.closePopups();
    if (this.chromeCrashTimer) {
      clearTimeout(this.chromeCrashTimer);
      this.chromeCrashTimer = null;
    }
    if (this.toastWindow) {
      this.toastWindow.destroy();
      this.toastWindow = null;
    }
    this.runtime.controllers.delete(this.windowId);
    const profile = this.runtime.profile || this.runtime.profileStore.get(this.profile.id);
    const keepForFreeze = profile.type === 'normal' && !this.runtime.ephemeral;
    if (this.removeOnClose && !keepForFreeze) {
      this.sessionStore.data.windows = this.sessionStore.data.windows.filter(
        (item) => item.id !== this.windowId,
      );
    }
    if (this.removeOnClose) {
      if (this.runtime.controllers.size === 0) {
        this.sessionStore.saveNow(true);
      } else {
        this.sessionStore.scheduleSave(false);
      }
    }
    this.onClosed(this);
  }
}

module.exports = {
  BrowserWindowController,
  CHROME_HEIGHT,
  GROUP_COLORS,
  TAB_STRIP_HEIGHT,
};
