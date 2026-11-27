'use strict';

const path = require('node:path');
const { BrowserWindow } = require('electron');

const WIDTH = 400;
const HEIGHT = 88;
const MARGIN = 14;

class ToastWindow {
  constructor(parent) {
    this.parent = parent;
    this.win = null;
    this.ready = false;
    this.pending = null;
    this.timer = null;
    this.visible = false;
    this.create();
  }

  create() {
    if (!this.parent || this.parent.isDestroyed()) {
      return;
    }
    this.win = new BrowserWindow({
      parent: this.parent,
      width: WIDTH,
      height: HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'toast.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.win.setIgnoreMouseEvents(true);
    this.win.loadFile(path.join(__dirname, '..', 'renderer', 'toast', 'index.html'));
    this.win.webContents.once('did-finish-load', () => {
      this.ready = true;
      if (this.pending) {
        const { message, type, dark, tokens } = this.pending;
        this.pending = null;
        this.render(message, type, dark, tokens);
      }
    });
    this.parent.on('move', () => this.position());
    this.parent.on('resize', () => this.position());
    this.parent.on('minimize', () => this.hide());
    this.parent.on('hide', () => this.hide());
    this.parent.once('closed', () => this.destroy());
  }

  position() {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    if (!this.parent || this.parent.isDestroyed()) {
      return;
    }
    const bounds = this.parent.getContentBounds();
    const x = bounds.x + bounds.width - WIDTH - MARGIN;
    const y = bounds.y + bounds.height - HEIGHT - MARGIN;
    this.win.setBounds({ x: Math.round(x), y: Math.round(y), width: WIDTH, height: HEIGHT });
  }

  show(message, type, dark, tokens) {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    if (!this.ready) {
      this.pending = { message, type, dark, tokens };
      return;
    }
    this.render(message, type, dark, tokens);
  }

  render(message, type, dark, tokens) {
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    this.win.webContents.send('toast:show', {
      message: String(message || ''),
      type: type === 'error' ? 'error' : 'info',
      dark: Boolean(dark),
      tokens: tokens && typeof tokens === 'object' ? tokens : null,
    });
    this.position();
    if (!this.visible) {
      this.win.showInactive();
      this.visible = true;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => this.hide(), 4500);
    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  hide() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.win || this.win.isDestroyed()) {
      return;
    }
    this.visible = false;
    this.win.hide();
  }

  destroy() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
    this.ready = false;
    this.pending = null;
  }
}

module.exports = { ToastWindow };
