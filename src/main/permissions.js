'use strict';

const { dialog } = require('electron');

const catalog = require('../shared/catalog');

const PERMISSION_LABELS = {
  camera: 'камере',
  microphone: 'микрофону',
  geolocation: 'геолокации',
  notifications: 'уведомлениям',
};

const SAFE_ALLOW = new Set([
  'fullscreen',
  'pointerLock',
  'clipboard-sanitized-write',
  'mediaKeySystem',
]);

function permissionKeys(permission, details) {
  if (permission === 'geolocation') {
    return ['geolocation'];
  }
  if (permission === 'notifications') {
    return ['notifications'];
  }
  if (permission === 'media') {
    const mediaTypes = Array.isArray(details && details.mediaTypes) ? details.mediaTypes : [];
    const keys = [];
    if (mediaTypes.includes('video')) {
      keys.push('camera');
    }
    if (mediaTypes.includes('audio')) {
      keys.push('microphone');
    }
    return keys.length ? keys : ['camera', 'microphone'];
  }
  return [];
}

function labelFor(keys) {
  const labels = keys.map((key) => PERMISSION_LABELS[key]).filter(Boolean);
  if (labels.length === 2) {
    return `${labels[0]} и ${labels[1]}`;
  }
  return labels[0] || 'дополнительным функциям';
}

function modeFor(profile, origin, key) {
  const decisions = profile.permissionDecisions || {};
  const siteDecisions = decisions[origin] || {};
  return siteDecisions[key] || profile.permissions[key] || 'ask';
}

function evaluate(profile, origin, keys) {
  const modes = keys.map((key) => modeFor(profile, origin, key));
  if (modes.includes('block')) {
    return { allowed: false, prompt: false };
  }
  if (modes.every((mode) => mode === 'allow')) {
    return { allowed: true, prompt: false };
  }
  return { allowed: false, prompt: true };
}

function attachPermissionHandlers(session, { getProfile, onProfileChanged }) {
  const pending = new Map();

  function check(webContents, permission, requestingOrigin, details) {
    let profile;
    try {
      profile = getProfile();
    } catch {
      return false;
    }
    const keys = permissionKeys(permission, details);
    if (keys.length === 0) {
      return SAFE_ALLOW.has(permission);
    }
    const origin = requestingOrigin || (details && details.requestingUrl) || '';
    const result = evaluate(profile, origin, keys);
    return result.allowed;
  }

  session.setPermissionCheckHandler(check);

  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    let profile;
    try {
      profile = getProfile();
    } catch {
      callback(false);
      return;
    }
    const keys = permissionKeys(permission, details);
    if (keys.length === 0) {
      callback(SAFE_ALLOW.has(permission));
      return;
    }
    const origin = (details && details.requestingUrl) || webContents.getURL() || '';
    let parsedOrigin = origin;
    try {
      parsedOrigin = new URL(origin).origin;
    } catch {
      // Оставляем исходную строку, если адрес не разобрался.
    }
    const result = evaluate(profile, parsedOrigin, keys);
    if (!result.prompt) {
      callback(result.allowed);
      return;
    }

    const pendingKey = `${profile.id}|${parsedOrigin}|${keys.join(',')}`;
    if (pending.has(pendingKey)) {
      pending.get(pendingKey).then(callback);
      return;
    }

    const host = (() => {
      try {
        return new URL(parsedOrigin).host;
      } catch {
        return parsedOrigin;
      }
    })();
    const owner = webContents.getOwnerBrowserWindow();
    const boxOptions = {
      type: 'question',
      title: 'Запрос доступа',
      message: `Сайт ${host} просит доступ к ${labelFor(keys)}`,
      detail: 'Разрешение можно изменить в настройках профиля.',
      buttons: ['Разрешить', 'Блокировать'],
      defaultId: 1,
      cancelId: 1,
      checkboxLabel: 'Запомнить для этого сайта',
      checkboxChecked: false,
      noLink: true,
    };
    const promise = (owner
      ? dialog.showMessageBox(owner, boxOptions)
      : dialog.showMessageBox(boxOptions))
      .then(({ response, checkboxChecked }) => {
        const allowed = response === 0;
        if (checkboxChecked) {
          const decisions = { ...(profile.permissionDecisions || {}) };
          const site = { ...(decisions[parsedOrigin] || {}) };
          for (const key of keys) {
            site[key] = allowed ? 'allow' : 'block';
          }
          decisions[parsedOrigin] = site;
          onProfileChanged({ permissionDecisions: decisions });
        }
        return allowed;
      })
      .catch(() => false)
      .finally(() => {
        pending.delete(pendingKey);
      });

    pending.set(pendingKey, promise);
    promise.then(callback);
  });
}

function permissionSummary(profile) {
  return catalog.PERMISSIONS.map((permission) => ({
    ...permission,
    value: profile.permissions[permission.id] || 'ask',
  }));
}

module.exports = {
  attachPermissionHandlers,
  permissionSummary,
};
