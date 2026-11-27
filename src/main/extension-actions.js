'use strict';

const fs = require('node:fs');
const path = require('node:path');

const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;
const OFFICIAL_STORE_HOSTS = new Set(['chromewebstore.google.com', 'chrome.google.com']);
const ICON_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
]);
const MAX_ICON_BYTES = 512 * 1024;

function parseOfficialStoreUrl(input) {
  const value = String(input || '').trim();
  if (!value) {
    return null;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') {
    return null;
  }
  if (url.username || url.password || url.port) {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!OFFICIAL_STORE_HOSTS.has(host)) {
    return null;
  }
  const segments = url.pathname.split('/').filter(Boolean);
  let candidate = null;
  if (host === 'chromewebstore.google.com') {
    if (segments[0] !== 'detail') {
      return null;
    }
    if (segments.length === 2 || segments.length === 3) {
      candidate = segments[segments.length - 1];
    }
  } else {
    if (segments[0] !== 'webstore' || segments[1] !== 'detail') {
      return null;
    }
    if (segments.length === 3 || segments.length === 4) {
      candidate = segments[segments.length - 1];
    }
  }
  if (!candidate || !EXTENSION_ID_PATTERN.test(candidate)) {
    return null;
  }
  return { id: candidate, url: url.toString() };
}

function parseOfficialStoreId(input) {
  const parsed = parseOfficialStoreUrl(input);
  return parsed ? parsed.id : null;
}

function safeRelativePath(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const raw = value.trim();
  if (!raw || raw.length > 512) {
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return null;
  }
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\')) {
    return null;
  }
  if (raw.includes('\0') || /[?#]/.test(raw)) {
    return null;
  }
  const normalized = path.posix.normalize(raw);
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../')
  ) {
    return null;
  }
  return normalized;
}

function extensionResourceUrl(extensionId, relativePath) {
  if (typeof extensionId !== 'string' || !EXTENSION_ID_PATTERN.test(extensionId)) {
    return null;
  }
  const safe = safeRelativePath(relativePath);
  if (!safe) {
    return null;
  }
  const encoded = safe
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `chrome-extension://${extensionId}/${encoded}`;
}

function validateExtensionUrl(value, extensionId) {
  const raw = String(value || '');
  if (!raw || typeof extensionId !== 'string' || !EXTENSION_ID_PATTERN.test(extensionId)) {
    return null;
  }
  if (/(?:^|\/)\.\.?(?:\/|$)|%2e/i.test(raw)) {
    return null;
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'chrome-extension:') {
    return null;
  }
  if (url.hostname !== extensionId) {
    return null;
  }
  if (url.username || url.password || url.port) {
    return null;
  }
  if (!url.pathname || url.pathname === '/' || url.pathname.startsWith('//')) {
    return null;
  }
  if (/(?:^|\/)\.\.?(?:\/|$)/.test(url.pathname)) {
    return null;
  }
  return url.toString();
}

function pickIconPath(manifest, action) {
  const candidates = [];
  const add = (value) => {
    if (typeof value === 'string' && value) {
      candidates.push(value);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const key of Object.keys(value)) {
        const size = Number(key);
        if (Number.isFinite(size) && size > 0 && typeof value[key] === 'string') {
          candidates.push({ size, value: value[key] });
        }
      }
    }
  };
  add(action && action.default_icon);
  add(manifest && manifest.icons);
  const sorted = candidates
    .map((item) => (typeof item === 'string' ? { size: 0, value: item } : item))
    .sort((left, right) => right.size - left.size);
  for (const item of sorted) {
    const safe = safeRelativePath(item.value);
    if (safe) {
      return safe;
    }
  }
  return null;
}

function describeManifestAction(manifest, extensionId) {
  const source = manifest && typeof manifest === 'object' ? manifest : {};
  const action =
    source.action && typeof source.action === 'object' && !Array.isArray(source.action)
      ? source.action
      : source.browser_action &&
          typeof source.browser_action === 'object' &&
          !Array.isArray(source.browser_action)
        ? source.browser_action
        : null;
  const optionsPath =
    safeRelativePath(source.options_ui && source.options_ui.page) ||
    safeRelativePath(source.options_page);
  const optionsUrl = optionsPath ? extensionResourceUrl(extensionId, optionsPath) : null;
  const iconPath = pickIconPath(source, action);
  const result = {
    hasAction: Boolean(action),
    kind: 'none',
    canLaunch: false,
    reason: null,
    notice: null,
    popupPath: null,
    popupUrl: null,
    optionsPath,
    optionsUrl,
    iconPath,
  };
  if (!action) {
    result.reason =
      'У расширения нет action или browser_action, поэтому запускать нечего.';
    return result;
  }
  const defaultPopup = action.default_popup;
  if (defaultPopup !== undefined && defaultPopup !== null && defaultPopup !== '') {
    const popupPath = safeRelativePath(defaultPopup);
    const popupUrl = popupPath ? extensionResourceUrl(extensionId, popupPath) : null;
    if (!popupPath || !popupUrl) {
      result.reason =
        'Некорректный путь default_popup: он должен указывать на файл внутри расширения.';
      return result;
    }
    result.kind = 'popup';
    result.canLaunch = true;
    result.popupPath = popupPath;
    result.popupUrl = popupUrl;
    return result;
  }
  const withoutPopup =
    'У расширения нет default_popup. Chrome не позволяет другому браузеру программно вызвать chrome.action.onClicked.';
  if (optionsUrl) {
    result.kind = 'options';
    result.canLaunch = true;
    result.notice = `${withoutPopup} Открываем страницу настроек расширения.`;
    return result;
  }
  result.reason = `${withoutPopup} Страница настроек у расширения не объявлена.`;
  return result;
}

function readExtensionIcon(manifestRoot, relativePath) {
  const safe = safeRelativePath(relativePath);
  if (!safe) {
    return null;
  }
  const extension = path.extname(safe).toLowerCase();
  const mime = ICON_TYPES.get(extension);
  if (!mime) {
    return null;
  }
  try {
    const root = fs.realpathSync(path.resolve(manifestRoot));
    const target = fs.realpathSync(path.resolve(root, safe));
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      return null;
    }
    const stat = fs.statSync(target);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_ICON_BYTES) {
      return null;
    }
    const buffer = fs.readFileSync(target);
    return `data:${mime};base64,${buffer.toString('base64')}`;
  } catch {
    return null;
  }
}

module.exports = {
  describeManifestAction,
  extensionResourceUrl,
  parseOfficialStoreId,
  parseOfficialStoreUrl,
  readExtensionIcon,
  safeRelativePath,
  validateExtensionUrl,
};
