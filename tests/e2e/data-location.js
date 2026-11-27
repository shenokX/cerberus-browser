'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const { extensionIdForPath } = require('../../src/main/extension-id');

const root = path.resolve(__dirname, '..', '..');
const isolate = path.join(root, '.test-data-location');
const localAppData = path.join(isolate, 'local');
const appData = path.join(isolate, 'roaming');
const configDir = path.join(isolate, 'config');
const sourceData = path.join(localAppData, 'Cerberus');
const targetData = path.join(isolate, 'new-data');
const configFile = path.join(configDir, 'data-location.json');
const executablePath = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const extensionFixture = path.join(root, 'tests', 'fixtures', 'extension-v1');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeout, label) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await check();
    if (value) {
      return value;
    }
    await delay(120);
  }
  throw new Error(`Не дождались: ${label}`);
}

function environment() {
  const env = { ...process.env };
  delete env.CERBERUS_DATA_DIR;
  delete env.KEDR_DATA_DIR;
  delete env.PORTABLE_EXECUTABLE_DIR;
  return {
    ...env,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
    CERBERUS_CONFIG_DIR: configDir,
    CERBERUS_TEST: '1',
    CERBERUS_TEST_DATA_LOCATION: '1',
    CERBERUS_ALLOW_MULTI: '1',
  };
}

async function launchApp() {
  return electron.launch({
    executablePath,
    args: ['.', '--dev'],
    cwd: root,
    env: environment(),
    timeout: 40000,
  });
}

async function managerWindow(app) {
  return waitFor(
    () => app.windows().find((win) => win.url().includes('manager/index.html')),
    20000,
    'окно менеджера',
  );
}

async function writeExtensionStorage(app, { profileId, extensionId, local, sync }) {
  return app.evaluate(
    async ({ BrowserWindow }, payload) => {
      const test = globalThis.__cerberusTest;
      const win = new BrowserWindow({
        show: false,
        webPreferences: { session: test.getSession(payload.profileId) },
      });
      try {
        await win.loadURL(`chrome-extension://${payload.extensionId}/popup.html`);
        return await win.webContents.executeJavaScript(`(async () => {
          await chrome.storage.local.set(${JSON.stringify(payload.local)});
          await chrome.storage.sync.set(${JSON.stringify(payload.sync)});
          return true;
        })()`);
      } finally {
        win.destroy();
      }
    },
    { profileId, extensionId, local, sync },
  );
}

async function readExtensionStorage(app, { profileId, extensionId }) {
  return app.evaluate(
    async ({ BrowserWindow }, payload) => {
      const test = globalThis.__cerberusTest;
      const win = new BrowserWindow({
        show: false,
        webPreferences: { session: test.getSession(payload.profileId) },
      });
      try {
        await win.loadURL(`chrome-extension://${payload.extensionId}/popup.html`);
        return await win.webContents.executeJavaScript(`(async () => ({
          local: await chrome.storage.local.get('cerberusProbe'),
          sync: await chrome.storage.sync.get('cerberusProbe'),
        }))()`);
      } finally {
        win.destroy();
      }
    },
    { profileId, extensionId },
  );
}

async function main() {
  fs.rmSync(isolate, { recursive: true, force: true });
  let app = null;
  try {
    app = await launchApp();
    let manager = await managerWindow(app);
    await manager.waitForSelector('#newProfileBtn');

    await manager.click('.nav-item[data-view="settings"]');
    await manager.waitForSelector('#settingsTabs');
    await manager.click('#settingsTabs button[data-settings-tab="general"]');
    await manager.waitForSelector('#settingsDataPath');
    assert.equal(
      (await manager.locator('#settingsDataPath').innerText()).trim(),
      sourceData,
      'карточка данных показывает текущую папку',
    );
    assert.ok(
      await manager.locator('#settingsChangeData').isVisible(),
      'кнопка смены папки видна',
    );
    assert.equal(
      await manager.locator('#settingsChangeData').isEnabled(),
      true,
      'кнопка смены папки доступна при обычном запуске',
    );
    assert.ok(
      await manager.locator('#settingsOpenData').isVisible(),
      'существующая кнопка открытия папки сохранена',
    );
    assert.match(
      await manager.locator('#settingsDataChangeNote').innerText(),
      /перезапустится/i,
      'подпись предупреждает о перезапуске',
    );

    const chosenTarget = path.join(isolate, 'chosen-empty');
    await app.evaluate(({ dialog }, target) => {
      globalThis.__cerberusOriginalOpenDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, chosenTarget);
    await manager.click('#settingsChangeData');
    await manager.waitForSelector('#dataFolderConfirm');
    assert.equal(
      (await manager.locator('#dataFolderCurrent').innerText()).trim(),
      sourceData,
      'окно подтверждения показывает текущую папку',
    );
    assert.equal(
      (await manager.locator('#dataFolderTarget').innerText()).trim(),
      chosenTarget,
      'окно подтверждения показывает новую папку',
    );
    await manager.click('#dataFolderCancel');
    await manager.waitForSelector('#dataFolderConfirm', { state: 'detached' });

    await app.evaluate(({ dialog }, configPath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [configPath] });
    }, configDir);
    await assert.rejects(
      () => manager.evaluate(() => window.cerberusManager.chooseDataFolder()),
      /настройку расположения/i,
      'папка с настройкой расположения отклоняется',
    );
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = globalThis.__cerberusOriginalOpenDialog;
      delete globalThis.__cerberusOriginalOpenDialog;
    });

    const profile = await app.evaluate(() =>
      JSON.parse(
        JSON.stringify(
          globalThis.__cerberusTest.profileStore.create({
            name: 'Перенос',
            color: 'green',
            icon: 'work',
            type: 'normal',
          }),
        ),
      ),
    );
    const installed = await app.evaluate(
      async (_electron, { id, fixture }) => {
        const record = await globalThis.__cerberusTest.extensionManager.installForProfile(
          id,
          fixture,
        );
        globalThis.__cerberusTest.passwordVault.save({
          site: 'example.com',
          username: 'user',
          password: 'secret',
        });
        globalThis.__cerberusTest.extensionManager.pin(id, record.id);
        return { id: record.id };
      },
      { id: profile.id, fixture: extensionFixture },
    );
    assert.match(installed.id, /^[a-p]{32}$/);
    await writeExtensionStorage(app, {
      profileId: profile.id,
      extensionId: installed.id,
      local: { cerberusProbe: 'local-value' },
      sync: { cerberusProbe: 'sync-value' },
    });
    const storageBeforeMove = await readExtensionStorage(app, {
      profileId: profile.id,
      extensionId: installed.id,
    });
    assert.deepEqual(storageBeforeMove.local, { cerberusProbe: 'local-value' });
    assert.deepEqual(storageBeforeMove.sync, { cerberusProbe: 'sync-value' });
    await delay(500);
    fs.mkdirSync(path.join(sourceData, 'Partitions', 'manual'), { recursive: true });
    fs.writeFileSync(
      path.join(sourceData, 'Partitions', 'manual', 'Cookies'),
      'cookie-data',
      'utf8',
    );

    const prepared = await app.evaluate(
      (_electron, target) => globalThis.__cerberusTest.prepareDataLocationChange(target),
      targetData,
    );
    assert.equal(prepared.current, sourceData);
    assert.equal(prepared.target, targetData);
    const pending = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    assert.equal(pending.dataDir, sourceData);
    assert.equal(pending.pending.to, targetData);
    assert.equal(fs.existsSync(targetData), false, 'до перезапуска перенос не выполняется');

    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(1500);
    await app.close().catch(() => {});
    app = null;

    assert.ok(fs.existsSync(path.join(sourceData, 'profiles', profile.id, 'profile.json')));
    assert.equal(fs.existsSync(targetData), false, 'исходная папка не удалена');

    app = await launchApp();
    manager = await managerWindow(app);
    await manager.waitForSelector('#newProfileBtn');
    const state = await waitFor(
      async () =>
        app.evaluate(() => {
          const state = globalThis.__cerberusTest.buildManagerState();
          return state.dataDir && JSON.parse(JSON.stringify(state));
        }),
      20000,
      'состояние после переноса',
    );
    assert.equal(state.dataDir, targetData, 'приложение стартовало с новой папкой');
    assert.equal(state.dataLocation.source, 'config');
    assert.ok(
      state.profiles.some((item) => item.id === profile.id),
      'профиль перенесён',
    );

    const movedProfile = await app.evaluate(
      (_electron, id) => JSON.parse(JSON.stringify(globalThis.__cerberusTest.profileStore.get(id))),
      profile.id,
    );
    const movedExtension = movedProfile.extensions[0];
    assert.ok(
      movedExtension.sourcePath.startsWith(`${targetData}${path.sep}extensions`),
      'путь расширения переписан на новую папку',
    );
    assert.equal(
      movedExtension.id,
      extensionIdForPath(movedExtension.sourcePath),
      'идентификатор распакованного расширения соответствует новому пути',
    );
    assert.notEqual(movedExtension.id, installed.id, 'идентификатор распакованного расширения обновлён');
    assert.deepEqual(
      movedProfile.pinnedExtensions,
      [movedExtension.id],
      'закрепление переведено на новый идентификатор',
    );
    assert.ok(
      fs.existsSync(
        path.join(
          targetData,
          'Partitions',
          `profile-${profile.id}`,
          'Local Extension Settings',
          movedExtension.id,
        ),
      ),
      'chrome.storage.local перенесён в папку нового идентификатора',
    );
    assert.ok(
      fs.existsSync(
        path.join(
          targetData,
          'Partitions',
          `profile-${profile.id}`,
          'Sync Extension Settings',
          movedExtension.id,
        ),
      ),
      'chrome.storage.sync перенесён в папку нового идентификатора',
    );
    assert.ok(
      fs.existsSync(
        path.join(
          sourceData,
          'Partitions',
          `profile-${profile.id}`,
          'Local Extension Settings',
          installed.id,
        ),
      ),
      'исходные данные chrome.storage не изменены',
    );
    assert.ok(
      fs.existsSync(path.join(targetData, 'profiles', profile.id, 'session.json')),
      'сессия перенесена',
    );
    assert.ok(
      fs.existsSync(path.join(targetData, 'shared-passwords.json')),
      'пароли перенесены',
    );
    assert.ok(
      fs.existsSync(path.join(targetData, 'Partitions', 'manual', 'Cookies')),
      'cookies перенесены',
    );
    assert.ok(
      fs.existsSync(path.join(sourceData, 'profiles', profile.id, 'profile.json')),
      'исходная папка осталась на месте',
    );
    const finalConfig = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    assert.equal(finalConfig.dataDir, targetData);
    assert.equal(finalConfig.pending, null);
    assert.equal(fs.existsSync(path.join(targetData, '.cerberus-migration.json')), false);

    await manager.click('.nav-item[data-view="settings"]');
    await manager.click('#settingsTabs button[data-settings-tab="general"]');
    await manager.waitForSelector('#settingsDataPath');
    assert.equal(
      (await manager.locator('#settingsDataPath').innerText()).trim(),
      targetData,
      'карточка данных показывает новую папку',
    );

    await app.evaluate(
      (_electron, id) => globalThis.__cerberusTest.openProfile(id),
      profile.id,
    );
    await waitFor(
      () => app.windows().find((win) => win.url().includes('chrome/index.html')),
      20000,
      'окно перенесённого профиля',
    );
    const extensionLoaded = await waitFor(
      async () =>
        app.evaluate((_electron, { profileId, extensionId }) => {
          const session = globalThis.__cerberusTest.getSession(profileId);
          return session.extensions
            .getAllExtensions()
            .some((extension) => extension.id === extensionId);
        }, { profileId: profile.id, extensionId: movedExtension.id }),
      15000,
      'расширение после переноса',
    );
    assert.equal(extensionLoaded, true, 'расширение загружено в перенесённом профиле');
    const storageAfterMove = await readExtensionStorage(app, {
      profileId: profile.id,
      extensionId: movedExtension.id,
    });
    assert.deepEqual(
      storageAfterMove.local,
      { cerberusProbe: 'local-value' },
      'значение chrome.storage.local сохранилось',
    );
    assert.deepEqual(
      storageAfterMove.sync,
      { cerberusProbe: 'sync-value' },
      'значение chrome.storage.sync сохранилось',
    );

    console.log('DATA LOCATION TEST PASSED');
    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(1200);
    await app.close().catch(() => {});
    app = null;
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
  }
}

main()
  .then(() => {
    fs.rmSync(isolate, { recursive: true, force: true });
  })
  .catch((error) => {
    console.error('DATA LOCATION TEST FAILED', error);
    process.exitCode = 1;
  });
