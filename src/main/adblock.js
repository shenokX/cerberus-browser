'use strict';

// Блокировка рекламы и трекеров работает на официальном движке Ghostery
// Adblocker (MPL-2.0). Движок загружается из офлайн-файла рядом с модулем,
// поэтому браузер не скачивает правила и не выполняет удалённый JavaScript.
//
// Важно: здесь используется только @ghostery/adblocker, без
// @ghostery/adblocker-electron. Пакет для Electron регистрирует глобальные
// IPC-обработчики и собственный onBeforeRequest, что могло бы конфликтовать
// с остальными подсистемами Cerberus.

const fs = require('node:fs');
const path = require('node:path');
const { getDomain } = require('tldts');

const { ENGINE_VERSION, FiltersEngine, Request } = require('@ghostery/adblocker');
const { sanitizeExternalUrl, siteKey } = require('./urls');

const ADBLOCK_VERSION = '2.20.3';
const MAX_EXCEPTIONS = 200;
const MAX_EXCEPTION_LENGTH = 255;
const DEFAULT_ENGINE_PATH = path.join(__dirname, 'adblock-assets', 'engine.bin');

const RESOURCE_TYPES = {
  mainFrame: 'main_frame',
  subFrame: 'sub_frame',
  stylesheet: 'stylesheet',
  script: 'script',
  image: 'image',
  font: 'font',
  object: 'object',
  xhr: 'xmlhttprequest',
  fetch: 'xmlhttprequest',
  ping: 'ping',
  cspReport: 'csp_report',
  media: 'media',
  webSocket: 'websocket',
  websocket: 'websocket',
  other: 'other',
};

function normalizeException(value) {
  if (typeof value !== 'string') {
    return null;
  }
  let input = value.trim();
  if (!input || input.length > MAX_EXCEPTION_LENGTH) {
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
    // Разрешаем только http(s) и запись вида host:port.
    if (!/^https?:/i.test(input)) {
      if (!/^[a-z0-9.-]+:\d{1,5}(\/|$)/i.test(input)) {
        return null;
      }
      input = `http://${input}`;
    }
  } else {
    input = `https://${input}`;
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    return null;
  }
  return siteKey(`${parsed.protocol}//${parsed.host}`);
}

function normalizeExceptions(list) {
  if (!Array.isArray(list)) {
    return [];
  }
  const result = [];
  const seen = new Set();
  for (const item of list) {
    const site = normalizeException(item);
    if (!site || seen.has(site)) {
      continue;
    }
    seen.add(site);
    result.push(site);
    if (result.length >= MAX_EXCEPTIONS) {
      break;
    }
  }
  return result;
}

function isExceptionForUrl(exceptions, url) {
  if (!Array.isArray(exceptions) || exceptions.length === 0) {
    return false;
  }
  const key = siteKey(url);
  return Boolean(key && exceptions.includes(key));
}

function mapResourceType(value) {
  return RESOURCE_TYPES[value] || 'other';
}

function createEngineFromFilters(filters, options = {}) {
  return FiltersEngine.parse(String(filters || ''), options);
}

function pageDetails(url) {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    return {
      hostname,
      domain: getDomain(hostname) || hostname,
    };
  } catch {
    return { hostname: '', domain: '' };
  }
}

function requestFromDetails({ url, pageUrl, resourceType }) {
  const safePage = sanitizeExternalUrl(pageUrl) || url;
  const source = pageDetails(safePage);
  return Request.fromRawDetails({
    url,
    type: mapResourceType(resourceType),
    sourceUrl: safePage,
    sourceHostname: source.hostname,
    sourceDomain: source.domain,
  });
}

function matchRequest(engine, options = {}) {
  const {
    url,
    pageUrl,
    resourceType = 'other',
    exceptions = [],
    enabled = true,
  } = options;
  const safeUrl = sanitizeExternalUrl(url);
  if (!safeUrl) {
    return { block: false, reason: 'unsupported', filter: undefined, exception: undefined };
  }
  if (enabled === false) {
    return { block: false, reason: 'disabled', filter: undefined, exception: undefined };
  }
  const safePage = sanitizeExternalUrl(pageUrl) || safeUrl;
  if (isExceptionForUrl(exceptions, safePage)) {
    return { block: false, reason: 'site-exception', filter: undefined, exception: undefined };
  }
  if (!engine) {
    return { block: false, reason: 'engine-unavailable', filter: undefined, exception: undefined };
  }
  let response;
  try {
    response = engine.match(requestFromDetails({ url: safeUrl, pageUrl: safePage, resourceType }));
  } catch {
    return { block: false, reason: 'match-error', filter: undefined, exception: undefined };
  }
  if (response.match) {
    return {
      block: true,
      reason: 'blocked',
      filter: response.filter,
      exception: undefined,
    };
  }
  return {
    block: false,
    reason: response.exception ? 'filter-exception' : 'allowed',
    filter: response.filter,
    exception: response.exception,
  };
}

function getCosmeticStyles(engine, url) {
  if (!engine) {
    return '';
  }
  const safeUrl = sanitizeExternalUrl(url);
  if (!safeUrl) {
    return '';
  }
  const { hostname, domain } = pageDetails(safeUrl);
  if (!hostname) {
    return '';
  }
  try {
    const cosmetics = engine.getCosmeticsFilters({
      url: safeUrl,
      hostname,
      domain,
      getBaseRules: true,
      getInjectionRules: false,
      getExtendedRules: false,
      getRulesFromDOM: false,
      getRulesFromHostname: true,
      // Скриптлеты Ghostery намеренно не запрашиваем: в браузер вставляются
      // только CSS-правила, без удалённого и сгенерированного JavaScript.
    });
    return typeof cosmetics.styles === 'string' ? cosmetics.styles : '';
  } catch {
    return '';
  }
}

function resolveEnginePath(explicitPath) {
  if (explicitPath) {
    return explicitPath;
  }
  if (process.env.CERBERUS_TEST === '1' && process.env.CERBERUS_ADBLOCK_ENGINE) {
    return path.resolve(process.env.CERBERUS_ADBLOCK_ENGINE);
  }
  return DEFAULT_ENGINE_PATH;
}

class AdblockService {
  constructor({ appStore, enginePath, logger } = {}) {
    this.appStore = appStore;
    this.logger = logger || (() => {});
    this.enginePath = resolveEnginePath(enginePath);
    this.engine = null;
    this.error = null;
    this.sessions = new WeakSet();
    this.cosmeticKeys = new Map();
    this.loadEngine();
  }

  loadEngine() {
    const started = Date.now();
    try {
      const buffer = fs.readFileSync(this.enginePath);
      const engine = FiltersEngine.deserialize(new Uint8Array(buffer));
      const filters = engine.getFilters();
      this.engine = engine;
      this.info = {
        available: true,
        engine: 'Ghostery Adblocker',
        version: ADBLOCK_VERSION,
        engineVersion: ENGINE_VERSION,
        networkRules: filters.networkFilters.length,
        cosmeticRules: filters.cosmeticFilters.length,
        lists: engine.lists ? engine.lists.size : 0,
        bytes: buffer.length,
        loadMs: Date.now() - started,
        bundled: this.enginePath === DEFAULT_ENGINE_PATH,
      };
      this.logger('adblock-engine-ready', {
        networkRules: this.info.networkRules,
        cosmeticRules: this.info.cosmeticRules,
        loadMs: this.info.loadMs,
      });
    } catch (error) {
      this.error = error && error.message ? error.message : String(error);
      this.info = {
        available: false,
        engine: 'Ghostery Adblocker',
        version: ADBLOCK_VERSION,
        engineVersion: ENGINE_VERSION,
        networkRules: 0,
        cosmeticRules: 0,
        lists: 0,
        bytes: 0,
        loadMs: Date.now() - started,
        bundled: this.enginePath === DEFAULT_ENGINE_PATH,
        error: this.error,
      };
      this.logger('adblock-engine-error', { error: this.error });
    }
  }

  isEnabled() {
    return Boolean(this.appStore) && this.appStore.settings.adblockEnabled !== false;
  }

  isExcepted(profile, url) {
    return Boolean(profile) && isExceptionForUrl(profile.adblockExceptions || [], url);
  }

  status() {
    return { ...this.info };
  }

  /**
   * Подключает блокировку к сессии. Обработчик onBeforeRequest ставится один
   * раз на сессию и не перезаписывает onBeforeSendHeaders/onHeadersReceived,
   * которые использует политика cookies.
   */
  attachSession(session, { getProfile, getPageUrl, onBlocked } = {}) {
    if (!session || this.sessions.has(session)) {
      return false;
    }
    this.sessions.add(session);
    session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'] },
      (details, callback) => {
        let profile = null;
        try {
          profile = getProfile ? getProfile() : null;
        } catch {
          profile = null;
        }
        let pageUrl = details.url;
        try {
          pageUrl = getPageUrl ? getPageUrl(details) : details.url;
        } catch {
          pageUrl = details.url;
        }
        const outcome = matchRequest(this.engine, {
          url: details.url,
          pageUrl,
          resourceType: details.resourceType,
          exceptions: profile ? profile.adblockExceptions : [],
          enabled: this.isEnabled(),
        });
        if (outcome.block) {
          try {
            if (onBlocked) {
              onBlocked(details, pageUrl, outcome);
            }
          } catch {
            // Счётчик не должен мешать блокировке запроса.
          }
          callback({ cancel: true });
          return;
        }
        callback({});
      },
    );
    return true;
  }

  /**
   * Вставляет только CSS-косметику. Возвращает true, если стили применены.
   * Старый набор стилей для этого webContents снимается перед вставкой.
   */
  async applyCosmetics(profile, contents, url) {
    if (!contents || contents.isDestroyed()) {
      return false;
    }
    const id = contents.id;
    const previous = this.cosmeticKeys.get(id);
    if (previous) {
      this.cosmeticKeys.delete(id);
      try {
        await contents.removeInsertedCSS(previous);
      } catch {
        // Навигация уже могла удалить вставленные стили.
      }
    }
    if (!this.engine || !this.isEnabled() || this.isExcepted(profile, url)) {
      return false;
    }
    const styles = getCosmeticStyles(this.engine, url);
    if (!styles) {
      return false;
    }
    try {
      const key = await contents.insertCSS(styles, { cssOrigin: 'user' });
      if (key) {
        this.cosmeticKeys.set(id, key);
      }
      return Boolean(key);
    } catch {
      return false;
    }
  }

  clearCosmetics(contents) {
    if (!contents) {
      return;
    }
    const id = contents.id;
    const key = this.cosmeticKeys.get(id);
    if (!key) {
      return;
    }
    this.cosmeticKeys.delete(id);
    try {
      contents.removeInsertedCSS(key).catch(() => {});
    } catch {
      // webContents мог быть уже уничтожен.
    }
  }
}

module.exports = {
  ADBLOCK_VERSION,
  AdblockService,
  createEngineFromFilters,
  getCosmeticStyles,
  isExceptionForUrl,
  mapResourceType,
  matchRequest,
  normalizeException,
  normalizeExceptions,
};
