'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, shell } = require('electron');

const { readJson, writeJson } = require('./atomic');
const { profileFile } = require('./paths');

const INVALID_FILENAME = /[<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function safeFilename(input) {
  let name = path.basename(String(input || 'download')).replace(INVALID_FILENAME, '_').trim();
  if (!name || name === '.' || name === '..') {
    name = 'download';
  }
  if (RESERVED_NAMES.test(name)) {
    name = `_${name}`;
  }
  return name.slice(0, 180);
}

function uniquePath(directory, filename) {
  fs.mkdirSync(directory, { recursive: true });
  const parsed = path.parse(safeFilename(filename));
  let candidate = path.join(directory, `${parsed.name}${parsed.ext}`);
  let index = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(directory, `${parsed.name} (${index})${parsed.ext}`);
    index += 1;
  }
  return candidate;
}

class DownloadStore {
  constructor(dataDir, profileId) {
    this.filePath = profileFile(dataDir, profileId, 'downloads.json');
    this.timer = null;
    this.data = readJson(this.filePath, { schemaVersion: 1, items: [] });
    if (!Array.isArray(this.data.items)) {
      this.data.items = [];
    }
    let changed = false;
    for (const item of this.data.items) {
      if (item.state === 'progressing' || item.state === 'paused') {
        item.state = 'interrupted';
        item.error = 'Загрузка прервана при завершении приложения';
        changed = true;
      }
    }
    if (changed) {
      this.saveNow();
    }
  }

  saveNow() {
    writeJson(this.filePath, this.data);
  }

  scheduleSave() {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.saveNow();
    }, 400);
    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  list() {
    return this.data.items;
  }

  add(record) {
    this.data.items.unshift(record);
    if (this.data.items.length > 200) {
      this.data.items.length = 200;
    }
    this.saveNow();
  }

  update(recordId, patch) {
    const item = this.data.items.find((entry) => entry.id === recordId);
    if (!item) {
      return null;
    }
    Object.assign(item, patch);
    this.scheduleSave();
    return item;
  }

  remove(recordId) {
    this.data.items = this.data.items.filter((entry) => entry.id !== recordId);
    this.saveNow();
  }

  clearCompleted() {
    this.data.items = this.data.items.filter(
      (entry) => entry.state === 'progressing' || entry.state === 'paused',
    );
    this.saveNow();
  }

  clearAll() {
    this.data.items = [];
    this.saveNow();
  }
}

class DownloadManager {
  constructor({ dataDir, onChange, onCompleted }) {
    this.dataDir = dataDir;
    this.onChange = onChange || (() => {});
    this.onCompleted = onCompleted || (() => {});
    this.stores = new Map();
    this.active = new Map();
    this.sessions = new Set();
    this.notifyTimers = new Map();
    this.recentUrls = new Map();
  }

  store(profileId) {
    if (!this.stores.has(profileId)) {
      this.stores.set(profileId, new DownloadStore(this.dataDir, profileId));
    }
    return this.stores.get(profileId);
  }

  attach(session, profileId) {
    if (this.sessions.has(session)) {
      return;
    }
    this.sessions.add(session);
    session.on('will-download', (event, item) => {
      this.handleDownload(item, profileId);
    });
  }

  rememberDownloadUrl(url) {
    if (!url) {
      return;
    }
    const now = Date.now();
    this.recentUrls.set(url, now);
    for (const [item, at] of this.recentUrls) {
      if (now - at > 30000) {
        this.recentUrls.delete(item);
      }
    }
  }

  isRecentDownload(url) {
    if (!url) {
      return false;
    }
    const at = this.recentUrls.get(url);
    if (!at) {
      return false;
    }
    if (Date.now() - at > 30000) {
      this.recentUrls.delete(url);
      return false;
    }
    return true;
  }

  handleDownload(item, profileId) {
    this.rememberDownloadUrl(item.getURL());
    const downloadsDir = app.getPath('downloads');
    const savePath = uniquePath(downloadsDir, item.getFilename());
    item.setSavePath(savePath);
    const record = {
      id: crypto.randomUUID(),
      filename: path.basename(savePath),
      url: item.getURL(),
      savePath,
      state: 'progressing',
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      error: null,
    };
    this.store(profileId).add(record);
    this.active.set(record.id, { item, profileId, record });
    this.notify(profileId, true);

    item.on('updated', (_event, state) => {
      const entry = this.active.get(record.id);
      if (!entry) {
        return;
      }
      entry.record.receivedBytes = item.getReceivedBytes();
      entry.record.totalBytes = item.getTotalBytes();
      entry.record.state =
        state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      this.store(profileId).update(record.id, entry.record);
      this.notify(profileId);
    });

    item.once('done', (_event, state) => {
      const entry = this.active.get(record.id);
      if (!entry) {
        return;
      }
      const finalState =
        state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted';
      entry.record.state = finalState;
      entry.record.receivedBytes = item.getReceivedBytes();
      entry.record.totalBytes = item.getTotalBytes();
      entry.record.completedAt = new Date().toISOString();
      entry.record.error =
        finalState === 'interrupted' ? 'Загрузка прервана' : finalState === 'cancelled' ? 'Отменено' : null;
      this.store(profileId).update(record.id, entry.record);
      this.active.delete(record.id);
      this.notify(profileId, true);
      if (finalState === 'completed') {
        this.onCompleted(profileId, entry.record);
      }
    });
  }

  notify(profileId, immediate = false) {
    const existing = this.notifyTimers.get(profileId);
    if (existing) {
      clearTimeout(existing);
    }
    const delay = immediate ? 0 : 180;
    const timer = setTimeout(() => {
      this.notifyTimers.delete(profileId);
      this.onChange(profileId);
    }, delay);
    if (timer.unref) {
      timer.unref();
    }
    this.notifyTimers.set(profileId, timer);
  }

  list(profileId) {
    if (String(profileId).startsWith('private-')) {
      return [];
    }
    return this.store(profileId).list();
  }

  hasActiveDownloads() {
    return this.active.size > 0;
  }

  activeCount() {
    return this.active.size;
  }

  activeForProfile(profileId) {
    return [...this.active.values()].filter((entry) => entry.profileId === profileId);
  }

  cancelProfile(profileId) {
    for (const entry of this.active.values()) {
      if (entry.profileId !== profileId) {
        continue;
      }
      try {
        entry.item.cancel();
      } catch {
        // Загрузка могла завершиться между проверкой и отменой.
      }
    }
  }

  flushProfile(profileId) {
    const store = this.stores.get(profileId);
    if (!store) {
      return;
    }
    if (store.timer) {
      clearTimeout(store.timer);
      store.timer = null;
    }
    store.saveNow();
  }

  forgetProfile(profileId) {
    const store = this.stores.get(profileId);
    if (store && store.timer) {
      clearTimeout(store.timer);
      store.timer = null;
    }
    this.stores.delete(profileId);
    for (const [recordId, entry] of [...this.active.entries()]) {
      if (entry.profileId === profileId) {
        this.active.delete(recordId);
      }
    }
  }

  pause(profileId, recordId) {
    const entry = this.active.get(recordId);
    if (entry && entry.profileId === profileId && !entry.item.isPaused()) {
      entry.item.pause();
      this.notify(profileId, true);
    }
  }

  resume(profileId, recordId) {
    const entry = this.active.get(recordId);
    if (entry && entry.profileId === profileId && entry.item.canResume()) {
      entry.item.resume();
      this.notify(profileId, true);
    }
  }

  cancel(profileId, recordId) {
    const entry = this.active.get(recordId);
    if (entry && entry.profileId === profileId) {
      entry.item.cancel();
    }
  }

  remove(profileId, recordId) {
    const entry = this.active.get(recordId);
    if (entry && entry.profileId === profileId) {
      entry.item.cancel();
    }
    this.store(profileId).remove(recordId);
    this.notify(profileId, true);
  }

  clearCompleted(profileId) {
    this.store(profileId).clearCompleted();
    this.notify(profileId, true);
  }

  clearProfile(profileId) {
    this.cancelProfile(profileId);
    this.store(profileId).clearAll();
    this.notify(profileId, true);
  }

  open(recordId, profileId) {
    const record = this.store(profileId)
      .list()
      .find((entry) => entry.id === recordId);
    if (record && record.state === 'completed' && fs.existsSync(record.savePath)) {
      shell.openPath(record.savePath);
    }
  }

  showInFolder(recordId, profileId) {
    const record = this.store(profileId)
      .list()
      .find((entry) => entry.id === recordId);
    if (record) {
      shell.showItemInFolder(record.savePath);
    }
  }

  cancelAll() {
    for (const entry of this.active.values()) {
      try {
        entry.item.cancel();
      } catch {
        // Загрузка могла завершиться между проверкой и отменой.
      }
    }
  }

  flushAll() {
    for (const store of this.stores.values()) {
      if (store.timer) {
        clearTimeout(store.timer);
        store.timer = null;
      }
      store.saveNow();
    }
  }
}

module.exports = {
  DownloadManager,
  safeFilename,
  uniquePath,
};
