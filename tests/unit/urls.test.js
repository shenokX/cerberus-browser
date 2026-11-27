'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const urls = require('../../src/main/urls');

test('resolveInput открывает адрес с протоколом', () => {
  assert.equal(urls.resolveInput('https://example.com/path?q=1'), 'https://example.com/path?q=1');
  assert.equal(urls.resolveInput('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/');
});

test('resolveInput добавляет протокол к домену', () => {
  assert.equal(urls.resolveInput('example.com'), 'https://example.com/');
  assert.equal(urls.resolveInput('www.example.com/a'), 'https://www.example.com/a');
  assert.equal(urls.resolveInput('localhost:3000'), 'http://localhost:3000/');
});

test('resolveInput превращает текст в поисковый запрос', () => {
  assert.equal(
    urls.resolveInput('браузер цербер'),
    `https://duckduckgo.com/?q=${encodeURIComponent('браузер цербер')}`,
  );
  assert.equal(
    urls.resolveInput('?точный запрос', 'yandex'),
    `https://yandex.ru/search/?text=${encodeURIComponent('точный запрос')}`,
  );
});

test('resolveInput отклоняет пустой ввод и неизвестные протоколы', () => {
  assert.equal(urls.resolveInput(''), null);
  assert.equal(urls.resolveInput('   '), null);
  assert.equal(urls.resolveInput('kedr://unknown'), null);
  assert.equal(urls.resolveInput('javascript:alert(1)'), null);
  assert.equal(urls.resolveInput('file:///C:/Windows'), null);
});

test('resolveInput открывает внутренние страницы Cerberus', () => {
  assert.equal(urls.resolveInput('cerberus://history'), 'cerberus://history');
  assert.equal(urls.resolveInput('cerberus://settings/burn'), 'cerberus://settings/burn');
  assert.equal(urls.resolveInput('cerberus://newtab/'), urls.NEW_TAB_URL);
  assert.equal(urls.internalPageFromUrl('cerberus://settings/passwords'), 'passwords');
  assert.equal(urls.internalPageFromUrl('kedr://settings/passwords'), 'passwords');
  assert.equal(urls.internalPageTitle('downloads'), 'Загрузки');
});

test('getSecurity определяет тип соединения', () => {
  assert.equal(urls.getSecurity('https://example.com'), 'secure');
  assert.equal(urls.getSecurity('http://example.com'), 'insecure');
  assert.equal(urls.getSecurity('cerberus://newtab/'), 'internal');
  assert.equal(urls.getSecurity('kedr://newtab/'), 'internal');
  assert.equal(urls.getSecurity('about:blank'), 'internal');
  assert.equal(urls.getSecurity('не адрес'), 'unknown');
});

test('getOrigin возвращает origin только для веба', () => {
  assert.equal(urls.getOrigin('https://example.com/a/b'), 'https://example.com');
  assert.equal(urls.getOrigin('http://127.0.0.1:8080/x'), 'http://127.0.0.1:8080');
  assert.equal(urls.getOrigin('cerberus://newtab/'), null);
  assert.equal(urls.getOrigin('kedr://newtab/'), null);
  assert.equal(urls.getOrigin('мусор'), null);
});

test('sanitizeExternalUrl пропускает только http и https', () => {
  assert.equal(urls.sanitizeExternalUrl('https://example.com/'), 'https://example.com/');
  assert.equal(urls.sanitizeExternalUrl('javascript:alert(1)'), null);
  assert.equal(urls.sanitizeExternalUrl('mailto:test@example.com'), null);
  assert.equal(urls.sanitizeExternalUrl(''), null);
});

test('isNewTabUrl распознаёт внутреннюю страницу', () => {
  assert.equal(urls.isNewTabUrl(''), true);
  assert.equal(urls.isNewTabUrl(urls.NEW_TAB_URL), true);
  assert.equal(urls.isNewTabUrl('about:blank'), true);
  assert.equal(urls.isNewTabUrl('https://example.com'), false);
});
