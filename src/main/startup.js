'use strict';

const path = require('node:path');

const STARTUP_ITEM_NAME = 'Cerberus';
const TEST_EXECUTABLE = 'C:\\Program Files\\Cerberus\\Cerberus.exe';

function normalizeExecutablePath(value) {
  return path.win32
    .normalize(String(value || ''))
    .replace(/\\+$/, '')
    .toLowerCase();
}

function isElectronExecutable(executable) {
  return /(^|[\\/])electron\.exe$/i.test(String(executable || ''));
}

function findStartupItem(launchItems, executable) {
  const expectedPath = normalizeExecutablePath(executable);
  if (!expectedPath) {
    return null;
  }
  return (
    (Array.isArray(launchItems) ? launchItems : []).find(
      (item) =>
        item &&
        item.name === STARTUP_ITEM_NAME &&
        item.scope === 'user' &&
        normalizeExecutablePath(item.path) === expectedPath,
    ) || null
  );
}

function createStartupService({
  app,
  platform = process.platform,
  env = process.env,
  testMode = false,
  readLoginItemSettings,
  setLoginItemSettings,
} = {}) {
  const executable =
    testMode || !app || typeof app.getPath !== 'function'
      ? TEST_EXECUTABLE
      : String(app.getPath('exe') || process.execPath);
  const packaged = testMode ? true : Boolean(app && app.isPackaged);
  const portable = Boolean(env && env.PORTABLE_EXECUTABLE_DIR);
  let unavailableReason = '';
  if (platform !== 'win32') {
    unavailableReason = 'unsupported';
  } else if (!packaged) {
    unavailableReason = 'dev';
  } else if (portable) {
    unavailableReason = 'portable';
  } else if (isElectronExecutable(executable)) {
    unavailableReason = 'dev';
  }
  const available = !unavailableReason;

  const fakeItems = [{ name: STARTUP_ITEM_NAME, scope: 'user', path: executable, enabled: false }];

  function readNative() {
    if (testMode) {
      return { launchItems: fakeItems.map((item) => ({ ...item })) };
    }
    if (typeof readLoginItemSettings === 'function') {
      return readLoginItemSettings({ path: executable, args: [] });
    }
    return app.getLoginItemSettings({ path: executable, args: [] });
  }

  function writeNative(settings) {
    if (testMode) {
      const item = findStartupItem(fakeItems, settings.path);
      if (item) {
        item.enabled = Boolean(settings.enabled);
        item.openAtLogin = Boolean(settings.openAtLogin);
      }
      return;
    }
    if (typeof setLoginItemSettings === 'function') {
      setLoginItemSettings(settings);
      return;
    }
    app.setLoginItemSettings(settings);
  }

  function status() {
    if (!available) {
      return {
        name: STARTUP_ITEM_NAME,
        available: false,
        registered: false,
        enabled: false,
        reason: unavailableReason,
      };
    }
    let settings;
    try {
      settings = readNative();
    } catch {
      return {
        name: STARTUP_ITEM_NAME,
        available: true,
        registered: false,
        enabled: false,
        reason: 'read-error',
      };
    }
    const item = findStartupItem(settings && settings.launchItems, executable);
    return {
      name: STARTUP_ITEM_NAME,
      available: true,
      registered: Boolean(item),
      enabled: Boolean(item && item.enabled),
      reason: item ? '' : 'not-registered',
    };
  }

  function setEnabled(value) {
    const next = Boolean(value);
    if (!available) {
      return status();
    }
    const current = status();
    if (current.reason === 'read-error') {
      throw new Error(
        'Не удалось прочитать состояние автозапуска Windows. Изменение не применено.',
      );
    }
    if (current.enabled === next) {
      return current;
    }

    writeNative({
      name: STARTUP_ITEM_NAME,
      path: executable,
      args: [],
      openAtLogin: true,
      enabled: next,
    });

    const after = status();
    if (after.reason === 'read-error' || !after.registered || after.enabled !== next) {
      throw new Error(
        'Windows не применила изменение автозапуска. Переключатель возвращён к системному значению.',
      );
    }
    return after;
  }

  const service = { status, setEnabled };
  if (testMode) {
    service.setExternalStateForTest = (value) => {
      fakeItems[0].enabled = Boolean(value);
      return status();
    };
  }
  return service;
}

module.exports = {
  STARTUP_ITEM_NAME,
  createStartupService,
  findStartupItem,
  isElectronExecutable,
  normalizeExecutablePath,
};
