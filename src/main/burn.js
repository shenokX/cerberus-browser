'use strict';

const { logEvent } = require('./logger');
const { getOrigin, siteKey } = require('./urls');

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

function fireproofSet(profile) {
  return new Set(
    (Array.isArray(profile.fireproofSites) ? profile.fireproofSites : [])
      .map((item) => siteKey(item))
      .filter(Boolean),
  );
}

function isFireproofOrigin(origin, sites) {
  const key = siteKey(origin);
  return Boolean(key && sites.has(key));
}

function isFireproofCookie(cookie, sites) {
  const domain = String(cookie.domain || '').replace(/^\./, '');
  const key = siteKey(`https://${domain}`);
  if (key && sites.has(key)) {
    return true;
  }
  for (const site of sites) {
    if (domain === site || domain.endsWith(`.${site}`)) {
      return true;
    }
  }
  return false;
}

function cookieUrl(cookie) {
  const domain = String(cookie.domain || '').replace(/^\./, '');
  const protocol = cookie.secure ? 'https' : 'http';
  return `${protocol}://${domain}${cookie.path || '/'}`;
}

function collectOrigins(runtime, profile) {
  const origins = new Set();
  const add = (url) => {
    const origin = getOrigin(url);
    if (origin) {
      origins.add(origin);
    }
  };
  for (const entry of runtime.historyStore.data.entries || []) {
    add(entry.url);
  }
  for (const item of runtime.bookmarkStore.data.items || []) {
    add(item.url);
  }
  for (const controller of runtime.controllers.values()) {
    for (const tab of controller.tabs.values()) {
      add(tab.url);
    }
  }
  for (const site of profile.fireproofSites || []) {
    add(`https://${site}`);
  }
  return origins;
}

async function preserveFireproofCookies(session, sites) {
  let cookies = [];
  try {
    cookies = await session.cookies.get({});
  } catch {
    return;
  }
  const preserved = cookies.filter((cookie) => isFireproofCookie(cookie, sites));
  try {
    await session.clearStorageData({ storages: ['cookies'] });
  } catch {
    return;
  }
  for (const cookie of preserved) {
    const payload = {
      url: cookieUrl(cookie),
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path || '/',
      secure: Boolean(cookie.secure),
      httpOnly: Boolean(cookie.httpOnly),
    };
    if (cookie.expirationDate) {
      payload.expirationDate = cookie.expirationDate;
    }
    if (cookie.sameSite && cookie.sameSite !== 'unspecified') {
      payload.sameSite = cookie.sameSite;
    }
    try {
      await session.cookies.set(payload);
    } catch (error) {
      logEvent('fireproof-cookie-restore-error', {
        domain: cookie.domain,
        error: error.message,
      });
    }
  }
}

async function burnProfileData({
  runtime,
  profile,
  downloadManager,
  since = null,
  resetSession = false,
}) {
  const session = runtime.session;
  const sites = fireproofSet(profile);
  await preserveFireproofCookies(session, sites);

  for (const origin of collectOrigins(runtime, profile)) {
    if (isFireproofOrigin(origin, sites)) {
      continue;
    }
    try {
      await session.clearStorageData({ origin, storages: STORAGE_TYPES });
    } catch (error) {
      logEvent('burn-origin-error', { origin, error: error.message });
    }
  }

  try {
    await session.clearCache();
    await session.clearAuthCache();
  } catch (error) {
    logEvent('burn-cache-error', { profileId: profile.id, error: error.message });
  }

  if (since) {
    runtime.historyStore.removeSince(since);
  } else {
    runtime.historyStore.clear();
  }

  if (downloadManager) {
    downloadManager.clearProfile(profile.id);
  }

  runtime.sessionStore.data.closedTabs = [];
  if (resetSession) {
    runtime.sessionStore.reset();
  } else {
    runtime.sessionStore.scheduleSave(false);
  }

  logEvent('profile-burned', {
    profileId: profile.id,
    since: since || 'all',
    fireproofSites: sites.size,
  });
}

async function burnProfileOnClose({ runtime, profile, profileStore, downloadManager }) {
  if (runtime.burning) {
    return runtime.burning;
  }
  runtime.burning = (async () => {
    try {
      await burnProfileData({
        runtime,
        profile,
        downloadManager,
        since: null,
        resetSession: true,
      });
      profileStore.update(profile.id, { burnPending: false });
    } catch (error) {
      logEvent('burn-on-close-error', {
        profileId: profile.id,
        error: error.message,
      });
      throw error;
    } finally {
      runtime.burning = null;
    }
  })();
  return runtime.burning;
}

module.exports = {
  burnProfileData,
  burnProfileOnClose,
  fireproofSet,
  isFireproofOrigin,
};
