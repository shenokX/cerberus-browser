'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  STARTUP_ITEM_NAME,
  createStartupService,
  normalizeExecutablePath,
} = require('../../src/main/startup');

const EXECUTABLE = 'C:\\Program Files\\Cerberus\\Cerberus.exe';

function loginItem(overrides = {}) {
  return {
    name: STARTUP_ITEM_NAME,
    scope: 'user',
    path: EXECUTABLE,
    enabled: false,
    openAtLogin: false,
    ...overrides,
  };
}

function createHarness({
  platform = 'win32',
  isPackaged = true,
  env = {},
  launchItems = [],
  executable = EXECUTABLE,
  readError = null,
  writeError = null,
} = {}) {
  const items = launchItems.map((item) => ({ ...item }));
  const writes = [];
  const app = {
    isPackaged,
    getPath: (name) => (name === 'exe' ? executable : ''),
  };
  const service = createStartupService({
    app,
    platform,
    env,
    readLoginItemSettings: (settings) => {
      assert.deepEqual(settings, { path: executable, args: [] });
      if (readError) {
        throw readError;
      }
      return { launchItems: items.map((item) => ({ ...item })) };
    },
    setLoginItemSettings: (settings) => {
      if (writeError) {
        throw writeError;
      }
      writes.push({ ...settings });
      const index = items.findIndex(
        (item) =>
          item.name === settings.name &&
          item.scope === 'user' &&
          normalizeExecutablePath(item.path) === normalizeExecutablePath(settings.path),
      );
      const next = {
        name: settings.name,
        scope: 'user',
        path: settings.path,
        enabled: Boolean(settings.enabled),
        openAtLogin: Boolean(settings.openAtLogin),
      };
      if (index >= 0) {
        items[index] = { ...items[index], ...next };
      } else {
        items.push(next);
      }
    },
  });
  return {
    service,
    writes,
    items,
  };
}

test('свежая установка без записи считается выключенной', () => {
  const { service } = createHarness();
  const status = service.status();
  assert.equal(status.name, STARTUP_ITEM_NAME);
  assert.equal(status.available, true);
  assert.equal(status.registered, false);
  assert.equal(status.enabled, false);
  assert.equal(status.reason, 'not-registered');
});

test('выключенная запись Windows видна и остаётся выключенной', () => {
  const { service } = createHarness({ launchItems: [loginItem({ enabled: false })] });
  const status = service.status();
  assert.equal(status.registered, true);
  assert.equal(status.enabled, false);
  assert.equal(status.reason, '');
});

test('явное включение и выключение пишет одну именованную запись Windows', () => {
  const { service, writes, items } = createHarness({
    launchItems: [loginItem({ enabled: false })],
  });

  const enabled = service.setEnabled(true);
  assert.equal(enabled.enabled, true);
  assert.deepEqual(writes[0], {
    name: STARTUP_ITEM_NAME,
    path: EXECUTABLE,
    args: [],
    openAtLogin: true,
    enabled: true,
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].enabled, true);

  const disabled = service.setEnabled(false);
  assert.equal(disabled.enabled, false);
  assert.deepEqual(writes[1], {
    name: STARTUP_ITEM_NAME,
    path: EXECUTABLE,
    args: [],
    openAtLogin: true,
    enabled: false,
  });
  assert.equal(items.length, 1, 'выключение не удаляет системную запись');
  assert.equal(items[0].enabled, false);
});

test('состояние из Диспетчера задач читается без локального boolean', () => {
  const externalOff = createHarness({ launchItems: [loginItem({ enabled: false })] }).service.status();
  assert.equal(externalOff.enabled, false);
  const externalOn = createHarness({ launchItems: [loginItem({ enabled: true })] }).service.status();
  assert.equal(externalOn.enabled, true);
});

test('запись ищется строго по имени, области пользователя и пути без учёта регистра', () => {
  const { service } = createHarness({
    launchItems: [
      loginItem({ scope: 'system', enabled: true }),
      loginItem({ name: 'Cerberus Helper', enabled: true }),
      loginItem({ name: 'cerberus', enabled: true }),
      loginItem({ name: STARTUP_ITEM_NAME, path: 'C:\\Other\\Cerberus.exe', enabled: true }),
      loginItem({
        path: 'c:\\program files\\CERBERUS\\cerberus.exe',
        enabled: false,
      }),
    ],
  });

  const status = service.status();
  assert.equal(status.registered, true);
  assert.equal(status.enabled, false);
});

test('неподдерживаемая платформа ничего не пишет и остаётся выключенной', () => {
  for (const options of [
    { platform: 'linux' },
    { isPackaged: false },
    { env: { PORTABLE_EXECUTABLE_DIR: 'C:\\Cerberus Portable' } },
  ]) {
    const { service, writes } = createHarness(options);
    const status = service.status();
    assert.equal(status.available, false);
    assert.equal(status.enabled, false);
    const result = service.setEnabled(true);
    assert.equal(result.available, false);
    assert.equal(result.enabled, false);
    assert.equal(writes.length, 0, 'в dev, portable и вне Windows запись не создаётся');
  }
});

test('ошибка записи не подменяет системное состояние', () => {
  const failure = new Error('registry denied');
  const { service, items } = createHarness({
    launchItems: [loginItem({ enabled: false })],
    writeError: failure,
  });

  assert.throws(() => service.setEnabled(true), failure);
  assert.equal(service.status().enabled, false);
  assert.equal(items[0].enabled, false);
});

test('если Windows не применила значение, сервис сообщает ошибку', () => {
  const app = {
    isPackaged: true,
    getPath: () => EXECUTABLE,
  };
  const service = createStartupService({
    app,
    platform: 'win32',
    env: {},
    readLoginItemSettings: () => ({ launchItems: [loginItem({ enabled: false })] }),
    setLoginItemSettings: () => {},
  });

  assert.throws(() => service.setEnabled(true), /не применила/i);
  assert.equal(service.status().enabled, false);
});

test('ошибка чтения не включает автозапуск автоматически', () => {
  const failure = new Error('registry unreadable');
  const { service } = createHarness({ readError: failure });
  const status = service.status();
  assert.equal(status.enabled, false);
  assert.equal(status.reason, 'read-error');
  assert.throws(() => service.setEnabled(true), /не применила|не удалось/i);
});

test('тестовый режим использует подставной сервис без нативного реестра', () => {
  let nativeCalls = 0;
  const service = createStartupService({
    app: {
      isPackaged: false,
      getPath: () => EXECUTABLE,
    },
    platform: 'win32',
    env: {},
    testMode: true,
    readLoginItemSettings: () => {
      nativeCalls += 1;
      throw new Error('native read must not be called');
    },
    setLoginItemSettings: () => {
      nativeCalls += 1;
      throw new Error('native write must not be called');
    },
  });

  assert.equal(service.status().available, true);
  assert.equal(service.status().enabled, false);
  assert.equal(service.setEnabled(true).enabled, true);
  assert.equal(service.status().enabled, true);
  service.setExternalStateForTest(false);
  assert.equal(service.status().enabled, false);
  assert.equal(nativeCalls, 0);
});
