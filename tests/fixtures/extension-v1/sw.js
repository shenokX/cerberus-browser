'use strict';

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get('installs');
  await chrome.storage.local.set({ installs: Number(stored.installs || 0) + 1 });
  console.log('cerberus-test-sw installed');
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'cerberus-test-ping') {
    sendResponse({
      ok: true,
      version: chrome.runtime.getManifest().version,
      tab: sender.tab ? sender.tab.id : null,
    });
  }
  return false;
});
