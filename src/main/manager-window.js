'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BrowserWindow } = require('electron');

const { clampWindowBounds } = require('./bounds');
const { logEvent } = require('./logger');
const { isDark, tokensToPalette } = require('./theme');
const themeStore = require('./theme-store');

class ManagerWindow {
  constructor({ appStore, dataDir, getState, onClosed }) {
    this.appStore = appStore;
    this.dataDir = dataDir;
    this.getState = getState;
    this.onClosed = onClosed || (() => {});
    this.ready = false;
    this.boundsTimer = null;
    this.darkTheme = isDark(appStore.settings.theme);
    this.createWindow();
  }

  createWindow() {
    const palette = tokensToPalette(
      themeStore.tokensFor(this.appStore.settings, this.effectiveDark()),
    );
    const bounds = clampWindowBounds(this.appStore.settings.managerBounds, {
      width: 1120,
      height: 760,
    });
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
        height: 40,
      },
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'manager.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
      },
    });
    this.win.setTitle('Cerberus');
    this.win.setMenuBarVisibility(false);
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.win.webContents.on('will-attach-webview', (event) => event.preventDefault());
    const managerUrl = pathToFileURL(
      path.join(__dirname, '..', 'renderer', 'manager', 'index.html'),
    ).href;
    this.win.webContents.on('will-navigate', (event, url) => {
      if (url !== managerUrl) {
        event.preventDefault();
      }
    });
    this.win.webContents.once('did-finish-load', () => {
      this.ready = true;
      this.pushState();
      logEvent('manager-ready');
    });
    this.win.once('ready-to-show', () => {
      this.win.show();
      this.win.focus();
    });
    this.win.on('resize', () => this.scheduleBoundsSave());
    this.win.on('maximize', () => this.pushState());
    this.win.on('unmaximize', () => this.pushState());
    this.win.on('move', () => this.scheduleBoundsSave());
    this.win.on('close', () => this.saveBounds());
    this.win.on('closed', () => {
      this.ready = false;
      this.win = null;
      this.onClosed();
    });
    this.win.loadFile(path.join(__dirname, '..', 'renderer', 'manager', 'index.html'));
  }

  scheduleBoundsSave() {
    if (this.boundsTimer) {
      return;
    }
    this.boundsTimer = setTimeout(() => {
      this.boundsTimer = null;
      this.saveBounds();
    }, 350);
    if (this.boundsTimer.unref) {
      this.boundsTimer.unref();
    }
  }

  saveBounds() {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    try {
      this.appStore.update({ managerBounds: this.win.getNormalBounds() });
    } catch {
      // Окно могло быть уже закрыто.
    }
  }

  pushState() {
    if (!this.win || this.win.isDestroyed() || !this.ready) {
      return;
    }
    this.win.webContents.send('manager:state', this.getState());
  }

  show() {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    if (this.win.isMinimized()) {
      this.win.restore();
    }
    this.win.show();
    this.win.focus();
  }

  hide() {
    if (this.win && !this.win.isDestroyed()) {
      this.win.hide();
    }
  }

  isVisible() {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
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

  applyTheme() {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    const palette = tokensToPalette(
      themeStore.tokensFor(this.appStore.settings, this.effectiveDark()),
    );
    try {
      this.win.setBackgroundColor(palette.background);
      if (process.platform !== 'win32') {
        this.win.setTitleBarOverlay({
          color: palette.titleBar,
          symbolColor: palette.symbol,
          height: 40,
        });
      }
    } catch {
      // Оформление может быть недоступно, если окно закрывается.
    }
    this.pushState();
  }

  destroy() {
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
  }
}

module.exports = {
  ManagerWindow,
};
