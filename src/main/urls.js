'use strict';

const { SEARCH_ENGINES } = require('../shared/catalog');

const NEW_TAB_URL = 'cerberus://newtab/';
const SUPPORTED_PROTOCOLS = new Set(['http:', 'https:']);
const INTERNAL_PROTOCOLS = new Set(['cerberus:', 'chrome:', 'kedr:']);

const INTERNAL_PAGES = {
  newtab: { url: NEW_TAB_URL, title: 'Новая вкладка' },
  history: { url: 'cerberus://history', title: 'История' },
  bookmarks: { url: 'cerberus://bookmarks', title: 'Закладки' },
  downloads: { url: 'cerberus://downloads', title: 'Загрузки' },
  extensions: { url: 'cerberus://extensions', title: 'Расширения' },
  passwords: { url: 'cerberus://passwords', title: 'Пароли' },
  settings: { url: 'cerberus://settings', title: 'Настройки' },
  burn: { url: 'cerberus://settings/burn', title: 'Сжигание' },
  about: { url: 'cerberus://about', title: 'О программе' },
};

function internalPageFromUrl(value) {
  const input = String(value || '').trim();
  if (!input) {
    return null;
  }
  if (input === 'about:blank' || input === 'kedr://newtab' || input === 'kedr://newtab/') {
    return 'newtab';
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }
  if (!INTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  if (host === 'newtab') {
    return 'newtab';
  }
  if (host === 'password-manager' || host === 'passwords') {
    return 'passwords';
  }
  if (host === 'settings') {
    if (pathname === '/burn') {
      return 'burn';
    }
    if (pathname === '/passwords') {
      return 'passwords';
    }
    if (pathname === '/help' || pathname === '/about') {
      return 'about';
    }
    return 'settings';
  }
  if (host === 'about') {
    return 'about';
  }
  if (INTERNAL_PAGES[host]) {
    return host;
  }
  return null;
}

function internalPageUrl(name) {
  const page = INTERNAL_PAGES[name];
  return page ? page.url : null;
}

function internalPageTitle(name) {
  const page = INTERNAL_PAGES[name];
  return page ? page.title : '';
}

function isInternalUrl(value) {
  return Boolean(internalPageFromUrl(value));
}

function isNewTabUrl(value) {
  return !value || internalPageFromUrl(value) === 'newtab';
}

function searchUrl(query, engine = 'duckduckgo') {
  const selected = SEARCH_ENGINES[engine] || SEARCH_ENGINES.duckduckgo;
  return `${selected.url}${encodeURIComponent(query)}`;
}

function looksLikeHost(value) {
  if (!value || /\s/.test(value)) {
    return false;
  }
  if (/^localhost(:\d+)?(\/.*)?$/i.test(value)) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(value)) {
    return true;
  }
  return /^[^\s/:]+\.[^\s/:]{2,}(:\d+)?(\/.*)?$/.test(value);
}

function resolveInput(rawInput, engine = 'duckduckgo') {
  const input = String(rawInput || '').trim();
  if (!input) {
    return null;
  }
  const internal = internalPageFromUrl(input);
  if (internal) {
    return internalPageUrl(internal);
  }
  if (/^(cerberus|chrome|kedr):/i.test(input)) {
    return null;
  }
  if (input.startsWith('?')) {
    return searchUrl(input.slice(1).trim(), engine);
  }
  if (looksLikeHost(input)) {
    const withProtocol = /^localhost(:\d+)?/i.test(input) ? `http://${input}` : `https://${input}`;
    try {
      return new URL(withProtocol).toString();
    } catch {
      return null;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
    try {
      const parsed = new URL(input);
      if (SUPPORTED_PROTOCOLS.has(parsed.protocol)) {
        return parsed.toString();
      }
      return null;
    } catch {
      return null;
    }
  }
  return searchUrl(input, engine);
}

function getSecurity(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') {
      return 'secure';
    }
    if (parsed.protocol === 'http:') {
      return 'insecure';
    }
    if (INTERNAL_PROTOCOLS.has(parsed.protocol) || parsed.protocol === 'about:') {
      return 'internal';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

function getOrigin(url) {
  try {
    const parsed = new URL(url);
    if (!SUPPORTED_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function siteKey(value) {
  let host = '';
  try {
    const input = String(value || '').trim();
    if (!input) {
      return null;
    }
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : `https://${input}`);
    if (!SUPPORTED_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
  if (!host) {
    return null;
  }
  if (
    host === 'localhost' ||
    host.includes(':') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
  ) {
    return host;
  }
  const parts = host.split('.');
  if (parts.length <= 2) {
    return host;
  }
  const second = parts[parts.length - 2];
  if (['co', 'com', 'net', 'org', 'gov', 'edu', 'ac'].includes(second)) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

function sanitizeExternalUrl(url) {
  try {
    const parsed = new URL(url);
    return SUPPORTED_PROTOCOLS.has(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

module.exports = {
  INTERNAL_PAGES,
  NEW_TAB_URL,
  SEARCH_ENGINES,
  getHost,
  getOrigin,
  getSecurity,
  internalPageFromUrl,
  internalPageTitle,
  internalPageUrl,
  isInternalUrl,
  isNewTabUrl,
  resolveInput,
  sanitizeExternalUrl,
  searchUrl,
  siteKey,
};
