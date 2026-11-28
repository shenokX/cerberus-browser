'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { safeStorage } = require('electron');

const { readJson, writeJson } = require('./atomic');
const { exportCsv, parseCsv, rowsToEntries } = require('./password-csv');

function normalizeSite(value) {
  const input = String(value || '').trim();
  if (!input) {
    throw new Error('Введите адрес сайта');
  }
  let parsed;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
  } catch {
    throw new Error('Не удалось разобрать адрес сайта');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('Укажите адрес сайта');
  }
  return parsed.hostname.toLowerCase().replace(/^www\./, '');
}

function passwordIsWeak(secret) {
  const value = String(secret || '');
  if (value.length < 12) {
    return true;
  }
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) =>
    pattern.test(value),
  ).length;
  return classes < 3;
}

class PasswordVault {
  constructor(dataDir) {
    this.filePath = path.join(dataDir, 'shared-passwords.json');
    this.data = readJson(this.filePath, { schemaVersion: 1, items: [] });
    if (!Array.isArray(this.data.items)) {
      this.data.items = [];
    }
  }

  saveFile() {
    writeJson(this.filePath, this.data);
  }

  ensureEncryption() {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Системное хранилище паролей недоступно');
    }
  }

  encrypt(value) {
    this.ensureEncryption();
    return safeStorage.encryptString(String(value)).toString('base64');
  }

  decrypt(value) {
    this.ensureEncryption();
    return safeStorage.decryptString(Buffer.from(String(value), 'base64'));
  }

  list() {
    const entries = this.data.items.map((item) => {
      let secret = '';
      try {
        secret = this.decrypt(item.secret);
      } catch {
        secret = '';
      }
      return {
        id: item.id,
        site: item.site,
        username: item.username,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        secret,
      };
    });
    const counts = new Map();
    for (const entry of entries) {
      if (!entry.secret) {
        continue;
      }
      counts.set(entry.secret, (counts.get(entry.secret) || 0) + 1);
    }
    return entries
      .map(({ secret, ...item }) => ({
        ...item,
        weak: passwordIsWeak(secret),
        reused: Boolean(secret) && (counts.get(secret) || 0) > 1,
      }))
      .sort((left, right) => left.site.localeCompare(right.site, 'ru'));
  }

  find(id) {
    return this.data.items.find((item) => item.id === id) || null;
  }

  save({ id, site, username, password }) {
    const host = normalizeSite(site);
    const login = String(username || '').trim().slice(0, 200);
    if (!login) {
      throw new Error('Введите имя пользователя');
    }
    const secret = String(password || '');
    if (!id && !secret) {
      throw new Error('Введите пароль');
    }
    if (secret.length > 1024) {
      throw new Error('Пароль слишком длинный');
    }
    const now = new Date().toISOString();
    let item = id ? this.find(id) : null;
    if (id && !item) {
      throw new Error('Запись не найдена');
    }
    if (item) {
      item.site = host;
      item.username = login;
      item.updatedAt = now;
      if (secret) {
        item.secret = this.encrypt(secret);
      }
    } else {
      item = {
        id: crypto.randomUUID(),
        site: host,
        username: login,
        secret: this.encrypt(secret),
        createdAt: now,
        updatedAt: now,
      };
      this.data.items.push(item);
    }
    this.saveFile();
    return {
      id: item.id,
      site: item.site,
      username: item.username,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  reveal(id) {
    const item = this.find(id);
    if (!item) {
      throw new Error('Запись не найдена');
    }
    return this.decrypt(item.secret);
  }

  hasForSite(host) {
    let site;
    try {
      site = normalizeSite(host);
    } catch {
      return false;
    }
    return this.data.items.some((item) => item.site === site);
  }

  findForSite(host, username) {
    let site;
    try {
      site = normalizeSite(host);
    } catch {
      return null;
    }
    const login = username === undefined ? null : String(username || '').trim();
    const items = this.data.items.filter(
      (item) => item.site === site && (login === null || item.username === login),
    );
    items.sort((left, right) =>
      String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')),
    );
    return items[0] || null;
  }

  listForSite(host) {
    let site;
    try {
      site = normalizeSite(host);
    } catch {
      return [];
    }
    return this.data.items
      .filter((item) => item.site === site)
      .sort((left, right) => {
        const byDate = String(right.updatedAt || '').localeCompare(
          String(left.updatedAt || ''),
        );
        return byDate || left.username.localeCompare(right.username, 'ru');
      })
      .map((item) => ({
        id: item.id,
        username: item.username,
        updatedAt: item.updatedAt,
      }));
  }

  autofillForSite(host, id) {
    const item = this.find(String(id || ''));
    if (!item) {
      return null;
    }
    let site;
    try {
      site = normalizeSite(host);
    } catch {
      return null;
    }
    if (item.site !== site) {
      return null;
    }
    return {
      site: item.site,
      username: item.username,
      password: this.decrypt(item.secret),
    };
  }

  matches(host, username, password) {
    const item = this.findForSite(host, username);
    if (!item) {
      return false;
    }
    try {
      return this.decrypt(item.secret) === String(password || '');
    } catch {
      return false;
    }
  }

  exportCsv() {
    const items = this.data.items
      .slice()
      .sort((left, right) => left.site.localeCompare(right.site, 'ru'))
      .map((item) => ({
        site: item.site,
        url: `https://${item.site}/`,
        username: item.username,
        password: this.decrypt(item.secret),
      }));
    return exportCsv(items);
  }

  importCsv(text) {
    const { entries, skipped } = rowsToEntries(parseCsv(text));
    let imported = 0;
    let updated = 0;
    let ignored = skipped;
    const now = new Date().toISOString();

    for (const entry of entries) {
      let host;
      try {
        host = normalizeSite(entry.site);
      } catch {
        ignored += 1;
        continue;
      }
      const login = entry.username.trim().slice(0, 200);
      const secret = String(entry.password || '');
      if (!login || !secret || secret.length > 1024) {
        ignored += 1;
        continue;
      }
      const existing = this.data.items.find(
        (item) => item.site === host && item.username === login,
      );
      if (existing) {
        existing.secret = this.encrypt(secret);
        existing.updatedAt = now;
        updated += 1;
      } else {
        this.data.items.push({
          id: crypto.randomUUID(),
          site: host,
          username: login,
          secret: this.encrypt(secret),
          createdAt: now,
          updatedAt: now,
        });
        imported += 1;
      }
    }

    if (imported + updated > 0) {
      this.saveFile();
    }
    return { imported, updated, skipped: ignored };
  }

  remove(id) {
    const before = this.data.items.length;
    this.data.items = this.data.items.filter((item) => item.id !== id);
    if (this.data.items.length === before) {
      throw new Error('Запись не найдена');
    }
    this.saveFile();
  }
}

module.exports = {
  PasswordVault,
  normalizeSite,
};
