'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const {
  describeManifestAction,
  extensionResourceUrl,
  parseOfficialStoreId,
  parseOfficialStoreUrl,
  readExtensionIcon,
  validateExtensionUrl,
} = require('../../src/main/extension-actions');

const fixture = path.join(__dirname, '..', 'fixtures', 'extension-v1');
const extensionId = 'a'.repeat(32);

test('parseOfficialStoreUrl принимает только официальные страницы Chrome Web Store', () => {
  const id = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
  const official = [
    `https://chromewebstore.google.com/detail/dark-reader/${id}`,
    `https://chromewebstore.google.com/detail/dark-reader/${id}?hl=ru`,
    `https://chromewebstore.google.com/detail/${id}`,
    `https://chrome.google.com/webstore/detail/dark-reader/${id}`,
    `https://chrome.google.com/webstore/detail/${id}/`,
  ];
  for (const value of official) {
    const parsed = parseOfficialStoreUrl(value);
    assert.ok(parsed, `официальная ссылка распознана: ${value}`);
    assert.equal(parsed.id, id);
    assert.equal(parseOfficialStoreId(value), id);
  }

  const hostile = [
    `http://chromewebstore.google.com/detail/dark-reader/${id}`,
    `https://chromewebstore.google.com.evil.test/detail/dark-reader/${id}`,
    `https://evil.test/detail/dark-reader/${id}`,
    `https://chromewebstore.google.com/category/${id}`,
    `https://chromewebstore.google.com/detail/../${id}`,
    `https://chrome.google.com/webstore/category/${id}`,
    `javascript:https://chromewebstore.google.com/detail/dark-reader/${id}`,
    `https://chromewebstore.google.com:8443/detail/dark-reader/${id}`,
    `https://user:pass@chromewebstore.google.com/detail/dark-reader/${id}`,
  ];
  for (const value of hostile) {
    assert.equal(parseOfficialStoreUrl(value), null, `чужая ссылка отклонена: ${value}`);
    assert.equal(parseOfficialStoreId(value), null);
  }
});

test('describeManifestAction разбирает MV3 action с popup и options', () => {
  const action = describeManifestAction(
    {
      manifest_version: 3,
      action: { default_popup: 'popup.html' },
      options_ui: { page: 'options.html' },
      icons: { 16: 'icon16.png' },
    },
    extensionId,
  );
  assert.equal(action.kind, 'popup');
  assert.equal(action.canLaunch, true);
  assert.equal(action.popupUrl, `chrome-extension://${extensionId}/popup.html`);
  assert.equal(action.optionsUrl, `chrome-extension://${extensionId}/options.html`);
  assert.equal(action.iconPath, 'icon16.png');
  assert.equal(action.reason, null);
});

test('describeManifestAction разбирает MV2 browser_action', () => {
  const action = describeManifestAction(
    {
      manifest_version: 2,
      browser_action: { default_popup: 'ui/popup.html' },
      options_page: 'settings.html',
    },
    extensionId,
  );
  assert.equal(action.kind, 'popup');
  assert.equal(action.popupUrl, `chrome-extension://${extensionId}/ui/popup.html`);
  assert.equal(action.optionsUrl, `chrome-extension://${extensionId}/settings.html`);
});

test('describeManifestAction не подставляет путь вне расширения', () => {
  for (const defaultPopup of [
    'https://evil.test/popup.html',
    '//evil.test/popup.html',
    '/popup.html',
    '../popup.html',
    'ui/../../popup.html',
    'popup.html?x=1',
    'popup.html#fragment',
    'C:\\popup.html',
    'popup\\..\\evil.html',
  ]) {
    const action = describeManifestAction(
      { manifest_version: 3, action: { default_popup: defaultPopup } },
      extensionId,
    );
    assert.equal(action.canLaunch, false, defaultPopup);
    assert.equal(action.popupUrl, null, defaultPopup);
    assert.match(action.reason, /default_popup/);
  }
});

test('describeManifestAction честно объясняет отсутствие popup', () => {
  const withOptions = describeManifestAction(
    {
      manifest_version: 3,
      action: { default_title: 'Без popup' },
      options_ui: { page: 'options.html' },
    },
    extensionId,
  );
  assert.equal(withOptions.kind, 'options');
  assert.equal(withOptions.canLaunch, true);
  assert.match(withOptions.notice, /default_popup/);

  const withoutAction = describeManifestAction({ manifest_version: 3 }, extensionId);
  assert.equal(withoutAction.kind, 'none');
  assert.equal(withoutAction.canLaunch, false);
  assert.match(withoutAction.reason, /action/);

  const withoutOptions = describeManifestAction(
    { manifest_version: 3, action: { default_title: 'Без popup' } },
    extensionId,
  );
  assert.equal(withoutOptions.kind, 'none');
  assert.equal(withoutOptions.canLaunch, false);
  assert.match(withoutOptions.reason, /onClicked/);
});

test('validateExtensionUrl разрешает только свой origin и путь', () => {
  const own = `chrome-extension://${extensionId}/popup.html?x=1#top`;
  assert.equal(validateExtensionUrl(own, extensionId), own);
  for (const value of [
    `chrome-extension://${'b'.repeat(32)}/popup.html`,
    `https://${extensionId}/popup.html`,
    `file:///${extensionId}/popup.html`,
    `chrome-extension://${extensionId}`,
    `chrome-extension://${extensionId}/../evil.html`,
    `chrome-extension://${extensionId}//evil.test/popup.html`,
  ]) {
    assert.equal(validateExtensionUrl(value, extensionId), null, value);
  }
});

test('extensionResourceUrl кодирует безопасный относительный путь', () => {
  assert.equal(
    extensionResourceUrl(extensionId, 'ui/popup page.html'),
    `chrome-extension://${extensionId}/ui/popup%20page.html`,
  );
  assert.equal(extensionResourceUrl(extensionId, '../evil.html'), null);
  assert.equal(extensionResourceUrl(extensionId, 'https://evil.test/a.html'), null);
});

test('readExtensionIcon читает PNG из папки расширения и отсекает чужие файлы', () => {
  const icon = readExtensionIcon(fixture, 'icon16.png');
  assert.match(icon, /^data:image\/png;base64,/);
  assert.equal(readExtensionIcon(fixture, '../package.json'), null);
  assert.equal(readExtensionIcon(fixture, 'manifest.json'), null);
  assert.equal(readExtensionIcon(fixture, 'https://evil.test/icon.png'), null);
});
