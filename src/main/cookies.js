'use strict';

const { webContents } = require('electron');
const { getDomain } = require('tldts');

function siteKey(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return getDomain(parsed.hostname) || parsed.hostname;
  } catch {
    return null;
  }
}

function topLevelUrl(details) {
  if (details.resourceType === 'mainFrame') {
    return details.url;
  }
  if (Number.isInteger(details.webContentsId) && details.webContentsId >= 0) {
    const contents = webContents.fromId(details.webContentsId);
    if (contents && !contents.isDestroyed()) {
      const current = contents.getURL();
      if (current) {
        return current;
      }
    }
  }
  return details.referrer || null;
}

function isThirdParty(details) {
  const top = siteKey(topLevelUrl(details));
  const target = siteKey(details.url);
  if (!top || !target) {
    return false;
  }
  return top !== target;
}

function removeHeader(headers, name) {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) {
      delete headers[key];
    }
  }
}

function attachCookiePolicy(session, { getProfile }) {
  const filter = { urls: ['http://*/*', 'https://*/*'] };

  session.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    let profile;
    try {
      profile = getProfile();
    } catch {
      callback({});
      return;
    }
    if (!profile.blockThirdPartyCookies || !isThirdParty(details)) {
      callback({});
      return;
    }
    const requestHeaders = { ...(details.requestHeaders || {}) };
    removeHeader(requestHeaders, 'cookie');
    callback({ requestHeaders });
  });

  session.webRequest.onHeadersReceived(filter, (details, callback) => {
    let profile;
    try {
      profile = getProfile();
    } catch {
      callback({});
      return;
    }
    if (!profile.blockThirdPartyCookies || !isThirdParty(details)) {
      callback({});
      return;
    }
    const responseHeaders = {};
    for (const [key, value] of Object.entries(details.responseHeaders || {})) {
      if (key.toLowerCase() !== 'set-cookie') {
        responseHeaders[key] = value;
      }
    }
    callback({ responseHeaders });
  });
}

module.exports = {
  attachCookiePolicy,
  isThirdParty,
  siteKey,
};
