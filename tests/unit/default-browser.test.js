'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  PROG_ID,
  REGISTERED_APP,
  commandMatches,
  createDefaultBrowserService,
  normalizeHttpUrl,
  parseLaunchUrl,
  parseRegistrySnapshot,
  parseRegistryValue,
  queryRegistryValues,
} = require('../../src/main/default-browser');

test('parseLaunchUrl берёт только http и https', () => {
  assert.equal(
    parseLaunchUrl([
      'Cerberus.exe',
      '--profile',
      'abc',
      'https://example.com/path?q=1',
      'http://second.example',
    ]),
    'https://example.com/path?q=1',
  );
  assert.equal(parseLaunchUrl(['Cerberus.exe', '--flag']), null);
  assert.equal(parseLaunchUrl(['Cerberus.exe', 'file:///C:/secret.txt']), null);
  assert.equal(parseLaunchUrl(['Cerberus.exe', 'javascript:alert(1)']), null);
  assert.equal(parseLaunchUrl(['Cerberus.exe', 'cerberus://newtab/']), null);
  assert.equal(parseLaunchUrl([]), null);
});

test('normalizeHttpUrl нормализует адрес и отсекает чужие схемы', () => {
  assert.equal(normalizeHttpUrl('https://example.com'), 'https://example.com/');
  assert.equal(normalizeHttpUrl('http://example.com/a b'), 'http://example.com/a%20b');
  assert.equal(normalizeHttpUrl('file:///C:/secret.txt'), null);
  assert.equal(normalizeHttpUrl('data:text/html,hello'), null);
  assert.equal(normalizeHttpUrl(''), null);
});

test('commandMatches сравнивает только собственный exe', () => {
  const exe = 'C:\\Users\\Roman\\AppData\\Local\\Programs\\Cerberus\\Cerberus.exe';
  assert.equal(commandMatches(`"${exe}" "%1"`, exe), true);
  assert.equal(
    commandMatches(`"C:\\Other\\Cerberus\\Cerberus.exe" "%1"`, exe),
    false,
  );
  assert.equal(commandMatches('', exe), false);
});

test('parseRegistryValue читает строковое значение reg.exe', () => {
  const output = [
    '',
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice',
    `    ProgId    REG_SZ    ${PROG_ID}`,
    '',
  ].join('\r\n');
  assert.equal(parseRegistryValue(output, 'ProgId'), PROG_ID);
  assert.equal(parseRegistryValue('', 'ProgId'), '');
  assert.equal(parseRegistryValue(output, 'Other'), '');
});

test('parseRegistrySnapshot читает Unicode-значения из PowerShell-снимка', () => {
  const executable = 'D:\\vibe\\browser\\.install-test\\Цербер\\Cerberus.exe';
  const command = `"${executable}" "%1"`;
  const encode = (value) => Buffer.from(value, 'utf8').toString('base64');
  const output = [
    `command:${encode(command)}`,
    `http:${encode(PROG_ID)}`,
    `https:${encode(PROG_ID)}`,
    'ignored:не-поле',
    '',
  ].join('\r\n');

  assert.deepEqual(parseRegistrySnapshot(output), {
    command,
    http: PROG_ID,
    https: PROG_ID,
  });
  assert.deepEqual(parseRegistrySnapshot(''), {
    command: '',
    http: '',
    https: '',
  });
  assert.deepEqual(parseRegistrySnapshot('command:\r\nhttp:\r\nhttps:\r\n'), {
    command: '',
    http: '',
    https: '',
  });
});

function createService({
  isPackaged = true,
  env = {},
  platform = 'win32',
  openExternal,
  executable = 'C:\\Cerberus\\Cerberus.exe',
  readRegistry,
} = {}) {
  const calls = [];
  const app = {
    isPackaged,
    getPath: () => executable,
  };
  const shell = {
    openExternal: openExternal || (async (url) => {
      calls.push(url);
    }),
  };
  const options = { app, shell, platform, env };
  if (readRegistry) {
    options.readRegistry = readRegistry;
  }
  return {
    calls,
    service: createDefaultBrowserService(options),
  };
}

test('status распознаёт Unicode-путь в зарегистрированной команде', () => {
  const executable = 'D:\\vibe\\browser\\.install-test\\Цербер\\Cerberus.exe';
  const { service } = createService({
    executable,
    readRegistry: () => ({
      command: `"${executable}" "%1"`,
      http: PROG_ID,
      https: PROG_ID,
    }),
  });

  const status = service.status();
  assert.equal(status.registered, true);
  assert.equal(status.isDefault, true);
  assert.equal(status.reason, '');
  assert.equal(status.executable, executable);
  assert.equal(status.available, true);
});

test('status сохраняет причины not-registered и not-default', () => {
  const executable = 'D:\\vibe\\browser\\.install-test\\Цербер\\Cerberus.exe';
  const missing = createService({
    executable,
    readRegistry: () => ({ command: '', http: '', https: '' }),
  }).service.status();
  assert.equal(missing.registered, false);
  assert.equal(missing.isDefault, false);
  assert.equal(missing.reason, 'not-registered');

  const otherDefault = createService({
    executable,
    readRegistry: () => ({
      command: `"${executable}" "%1"`,
      http: PROG_ID,
      https: 'OtherBrowserURL',
    }),
  }).service.status();
  assert.equal(otherDefault.registered, true);
  assert.equal(otherDefault.isDefault, false);
  assert.equal(otherDefault.reason, 'not-default');
});

test('queryRegistryValues читает реальный HKCU только на чтение', (t) => {
  if (process.platform !== 'win32') {
    t.skip('Реестр Windows недоступен');
    return;
  }
  const values = queryRegistryValues();
  assert.equal(typeof values.command, 'string');
  assert.equal(typeof values.http, 'string');
  assert.equal(typeof values.https, 'string');
  if (!values.command) {
    t.skip('CerberusURL не зарегистрирован в этом профиле');
    return;
  }
  assert.match(values.command, /Cerberus\.exe/i);
});

test('status подтверждает реальную Unicode-команду из HKCU, если она есть', (t) => {
  if (process.platform !== 'win32') {
    t.skip('Реестр Windows недоступен');
    return;
  }
  const values = queryRegistryValues();
  const match = values.command.match(/^"([^"]+)"/);
  if (!match) {
    t.skip('CerberusURL не зарегистрирован в этом профиле');
    return;
  }

  const service = createDefaultBrowserService({
    app: { isPackaged: true, getPath: () => match[1] },
    shell: {},
    env: {},
  });
  const status = service.status();
  assert.equal(status.registered, true);
  assert.equal(status.executable, match[1]);
});

test('openSettings открывает зарегистрированную страницу приложений по умолчанию', async () => {
  const { calls, service } = createService();
  assert.equal(await service.openSettings(), true);
  assert.deepEqual(calls, [`ms-settings:defaultapps?registeredAppUser=${REGISTERED_APP}`]);
});

test('openSettings использует общий список приложений для dev и portable сборок', async () => {
  for (const options of [
    { isPackaged: false },
    { env: { PORTABLE_EXECUTABLE_DIR: 'C:\\Cerberus Portable' } },
  ]) {
    const { calls, service } = createService(options);
    assert.equal(await service.openSettings(), true);
    assert.deepEqual(calls, ['ms-settings:defaultapps']);
  }
});

test('openSettings пробрасывает ошибку shell.openExternal и не работает вне Windows', async () => {
  const failure = new Error('shell failed');
  const { service } = createService({
    openExternal: async () => {
      throw failure;
    },
  });
  await assert.rejects(service.openSettings(), failure);

  const nonWindows = createService({ platform: 'linux' }).service;
  await assert.rejects(nonWindows.openSettings(), /только в Windows/);
});
