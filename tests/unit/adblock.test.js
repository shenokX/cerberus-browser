'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const adblock = require('../../src/main/adblock');

const FIXTURE_FILTERS = [
  '||ads.example^$script',
  '||tracker.example^',
  '@@||ads.example/allowed.js$script',
  'shop.example##.ad-banner',
  '127.0.0.1##.local-ad',
  'shop.example##+js(set-constant, adblockFixture, true)',
].join('\n');

function engine() {
  return adblock.createEngineFromFilters(FIXTURE_FILTERS);
}

test('normalizeException принимает только http/https и приводит к ключу сайта', () => {
  assert.equal(adblock.normalizeException('https://Example.COM/path?q=1'), 'example.com');
  assert.equal(adblock.normalizeException('example.com/ads'), 'example.com');
  assert.equal(adblock.normalizeException('https://sub.example.co.uk/x'), 'example.co.uk');
  assert.equal(adblock.normalizeException('http://127.0.0.1:8080/'), '127.0.0.1');
  assert.equal(adblock.normalizeException('localhost:3000'), 'localhost');
});

test('normalizeException отклоняет небезопасные и служебные адреса', () => {
  for (const value of [
    '',
    '   ',
    'javascript:alert(1)',
    'file:///C:/Windows',
    'cerberus://settings',
    'chrome://extensions',
    'data:text/html,test',
    'не адрес',
    null,
    42,
  ]) {
    assert.equal(adblock.normalizeException(value), null, String(value));
  }
});

test('normalizeExceptions очищает, дедублирует и ограничивает список', () => {
  assert.deepEqual(
    adblock.normalizeExceptions([
      'https://Example.com/a',
      'example.com',
      'sub.example.com',
      'javascript:alert(1)',
      '',
      'tracker.example',
    ]),
    ['example.com', 'tracker.example'],
  );
  const many = Array.from({ length: 250 }, (_, index) => `site${index}.example`);
  assert.equal(adblock.normalizeExceptions(many).length, 200);
});

test('isExceptionForUrl сопоставляет сайт и поддомены', () => {
  assert.equal(adblock.isExceptionForUrl(['example.com'], 'https://sub.example.com/x'), true);
  assert.equal(adblock.isExceptionForUrl(['example.com'], 'https://example.net/x'), false);
  assert.equal(adblock.isExceptionForUrl(['127.0.0.1'], 'http://127.0.0.1:8080/'), true);
  assert.equal(adblock.isExceptionForUrl([], 'https://example.com/'), false);
  assert.equal(adblock.isExceptionForUrl(['example.com'], 'cerberus://settings'), false);
});

test('mapResourceType переводит типы Electron в типы Ghostery', () => {
  assert.equal(adblock.mapResourceType('mainFrame'), 'main_frame');
  assert.equal(adblock.mapResourceType('subFrame'), 'sub_frame');
  assert.equal(adblock.mapResourceType('script'), 'script');
  assert.equal(adblock.mapResourceType('stylesheet'), 'stylesheet');
  assert.equal(adblock.mapResourceType('image'), 'image');
  assert.equal(adblock.mapResourceType('xhr'), 'xmlhttprequest');
  assert.equal(adblock.mapResourceType('fetch'), 'xmlhttprequest');
  assert.equal(adblock.mapResourceType('font'), 'font');
  assert.equal(adblock.mapResourceType('media'), 'media');
  assert.equal(adblock.mapResourceType('websocket'), 'websocket');
  assert.equal(adblock.mapResourceType('unknown'), 'other');
});

test('matchRequest блокирует сторонний рекламный скрипт из локального фикстурного движка', () => {
  const result = adblock.matchRequest(engine(), {
    url: 'https://ads.example/banner.js',
    pageUrl: 'https://shop.example/',
    resourceType: 'script',
  });
  assert.equal(result.block, true);
  assert.ok(result.filter);
  assert.equal(result.exception, undefined);
});

test('matchRequest не блокирует первую сторону и явное исключение движка', () => {
  const local = adblock.matchRequest(engine(), {
    url: 'https://shop.example/app.js',
    pageUrl: 'https://shop.example/',
    resourceType: 'script',
  });
  assert.equal(local.block, false);

  const allowed = adblock.matchRequest(engine(), {
    url: 'https://ads.example/allowed.js',
    pageUrl: 'https://shop.example/',
    resourceType: 'script',
  });
  assert.equal(allowed.block, false);
  assert.ok(allowed.exception);
});

test('matchRequest учитывает пользовательское исключение сайта и общий выключатель', () => {
  const excepted = adblock.matchRequest(engine(), {
    url: 'https://ads.example/banner.js',
    pageUrl: 'https://shop.example/',
    resourceType: 'script',
    exceptions: ['shop.example'],
  });
  assert.equal(excepted.block, false);
  assert.equal(excepted.reason, 'site-exception');

  const disabled = adblock.matchRequest(engine(), {
    url: 'https://ads.example/banner.js',
    pageUrl: 'https://shop.example/',
    resourceType: 'script',
    enabled: false,
  });
  assert.equal(disabled.block, false);
  assert.equal(disabled.reason, 'disabled');
});

test('matchRequest не трогает служебные и небезопасные URL', () => {
  for (const url of ['cerberus://settings', 'file:///C:/Windows', 'data:text/html,test']) {
    const result = adblock.matchRequest(engine(), {
      url,
      pageUrl: 'https://shop.example/',
      resourceType: 'mainFrame',
    });
    assert.equal(result.block, false, url);
  }
});

test('getCosmeticStyles возвращает только безопасные стили и не возвращает скрипты', () => {
  const styles = adblock.getCosmeticStyles(engine(), 'https://shop.example/catalog');
  assert.match(styles, /\.ad-banner\s*\{\s*display:\s*none\s*!important/);
  assert.doesNotMatch(styles, /<script/i);
  assert.doesNotMatch(styles, /set-constant/);

  const local = adblock.getCosmeticStyles(engine(), 'http://127.0.0.1:8080/');
  assert.match(local, /\.local-ad\s*\{\s*display:\s*none\s*!important/);

  assert.equal(adblock.getCosmeticStyles(engine(), 'cerberus://settings'), '');
});

test('getCosmeticStyles не падает без движка', () => {
  assert.equal(adblock.getCosmeticStyles(null, 'https://shop.example/'), '');
});
