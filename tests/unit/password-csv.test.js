'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const csv = require('../../src/main/password-csv');

test('parseCsv читает кавычки, запятые и переводы строк', () => {
  const rows = csv.parseCsv(
    'name,url,username,password\r\n' +
      '"Example, Inc.",https://example.com/,user,"pass,word"\r\n' +
      'Дом,https://home.example/,дом,секрет\r\n',
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], ['Example, Inc.', 'https://example.com/', 'user', 'pass,word']);
  assert.deepEqual(rows[2], ['Дом', 'https://home.example/', 'дом', 'секрет']);
});

test('rowsToEntries понимает заголовок Chrome', () => {
  const rows = csv.parseCsv(
    'name,url,username,password\n' +
      'Example,https://example.com/login,user@example.com,secret\n' +
      'Пусто,,,\n',
  );
  const result = csv.rowsToEntries(rows);
  assert.deepEqual(result.entries, [
    {
      site: 'https://example.com/login',
      username: 'user@example.com',
      password: 'secret',
    },
  ]);
  assert.equal(result.skipped, 1);
});

test('rowsToEntries понимает русский заголовок и файл без заголовка', () => {
  const withHeader = csv.rowsToEntries(
    csv.parseCsv('Сайт,Логин,Пароль\nexample.com,user,secret\n'),
  );
  assert.equal(withHeader.entries.length, 1);
  assert.equal(withHeader.entries[0].site, 'example.com');

  const withoutHeader = csv.rowsToEntries(csv.parseCsv('example.com,user,secret\n'));
  assert.deepEqual(withoutHeader.entries, [
    { site: 'example.com', username: 'user', password: 'secret' },
  ]);
});

test('exportCsv экранирует поля и пишет заголовок', () => {
  const text = csv.exportCsv([
    {
      site: 'example.com',
      url: 'https://example.com/',
      username: 'user,name',
      password: 'pass"word',
    },
  ]);
  assert.match(text, /^name,url,username,password\r\n/);
  assert.match(text, /"user,name"/);
  assert.match(text, /"pass""word"/);
});
