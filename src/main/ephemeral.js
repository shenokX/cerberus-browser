'use strict';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

class MemorySessionStore {
  constructor() {
    this.data = {
      schemaVersion: 1,
      cleanExit: true,
      windows: [],
      lastActiveWindowId: null,
      closedTabs: [],
      savedAt: null,
    };
  }

  saveNow(cleanExit) {
    if (typeof cleanExit === 'boolean') {
      this.data.cleanExit = cleanExit;
    }
    this.data.savedAt = new Date().toISOString();
  }

  scheduleSave(cleanExit) {
    this.saveNow(cleanExit);
  }

  flush(cleanExit) {
    this.saveNow(cleanExit);
  }

  saveRecoveryCopy() {
    return null;
  }

  reset() {
    this.data = {
      schemaVersion: 1,
      cleanExit: true,
      windows: [],
      lastActiveWindowId: null,
      closedTabs: [],
      savedAt: null,
    };
  }
}

class MemoryHistoryStore {
  constructor() {
    this.items = [];
  }

  add(entry) {
    if (!entry || !entry.url || !/^https?:/i.test(entry.url)) {
      return null;
    }
    const record = {
      id: `private-${Date.now()}-${this.items.length}`,
      url: entry.url,
      title: entry.title || entry.url,
      visitedAt: entry.visitedAt || new Date().toISOString(),
    };
    this.items.unshift(record);
    if (this.items.length > 500) {
      this.items.length = 500;
    }
    return record;
  }

  updateTitle(url, title) {
    const latest = this.items.find((entry) => entry.url === url);
    if (latest && title) {
      latest.title = title;
    }
  }

  list(query, limit = 300) {
    const needle = String(query || '').trim().toLocaleLowerCase('ru');
    const source = needle
      ? this.items.filter(
          (entry) =>
            entry.url.toLocaleLowerCase('ru').includes(needle) ||
            String(entry.title || '').toLocaleLowerCase('ru').includes(needle),
        )
      : this.items;
    return source.slice(0, limit);
  }

  recent(limit = 6) {
    return this.items.slice(0, limit);
  }

  remove(entryId) {
    this.items = this.items.filter((entry) => entry.id !== entryId);
  }

  removeSince(cutoff) {
    const threshold = cutoff ? Date.parse(cutoff) : Number.NaN;
    if (Number.isNaN(threshold)) {
      this.items = [];
      return;
    }
    this.items = this.items.filter((entry) => Date.parse(entry.visitedAt) < threshold);
  }

  clear() {
    this.items = [];
  }

  flush() {
    // Приватная история живёт только до закрытия окна.
  }
}

class MemoryBookmarkStore {
  constructor() {
    this.items = [];
  }

  list(query) {
    const needle = String(query || '').trim().toLocaleLowerCase('ru');
    if (!needle) {
      return [...this.items];
    }
    return this.items.filter(
      (item) =>
        item.url.toLocaleLowerCase('ru').includes(needle) ||
        String(item.title || '').toLocaleLowerCase('ru').includes(needle),
    );
  }

  isBookmarked(url) {
    return this.items.some((item) => item.url === url);
  }

  add(url, title) {
    if (!/^https?:/i.test(url)) {
      throw new Error('Эту страницу нельзя добавить в закладки');
    }
    const existing = this.items.find((item) => item.url === url);
    if (existing) {
      return existing;
    }
    const item = {
      id: `private-${Date.now()}-${this.items.length}`,
      url,
      title: title || url,
      createdAt: new Date().toISOString(),
    };
    this.items.unshift(item);
    return item;
  }

  update(itemId, patch) {
    const item = this.items.find((entry) => entry.id === itemId);
    if (!item) {
      throw new Error('Закладка не найдена');
    }
    if (patch.title !== undefined) {
      item.title = String(patch.title || '').trim().slice(0, 200) || item.url;
    }
    return item;
  }

  remove(itemId) {
    this.items = this.items.filter((item) => item.id !== itemId);
  }
}

class MemoryProfileStore {
  constructor(profile) {
    this.profile = profile;
  }

  get() {
    return this.profile;
  }

  list() {
    return [];
  }

  update(_profileId, patch) {
    this.profile = { ...this.profile, ...clone(patch) };
    return this.profile;
  }

  markOpened() {
    return this.profile;
  }

  markFrozen() {
    return this.profile;
  }
}

function createPrivateRuntime({ profileId, profile, session }) {
  return {
    profileId,
    profile,
    profileStore: new MemoryProfileStore(profile),
    session,
    sessionStore: new MemorySessionStore(),
    historyStore: new MemoryHistoryStore(),
    bookmarkStore: new MemoryBookmarkStore(),
    controllers: new Map(),
    opening: null,
    closingProfile: false,
    ephemeral: true,
  };
}

module.exports = {
  MemoryBookmarkStore,
  MemoryHistoryStore,
  MemoryProfileStore,
  MemorySessionStore,
  createPrivateRuntime,
};
