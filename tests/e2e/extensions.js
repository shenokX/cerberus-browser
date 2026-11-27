'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const { writeCrx3 } = require('../helpers/crx-pack');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-extensions');
const outputDir = path.join(root, '.test-output');
const fixtureV1 = path.join(root, 'tests', 'fixtures', 'extension-v1');
const fixtureV2 = path.join(outputDir, 'extension-v2');
const storeId = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, timeout, label) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await check();
    if (value) {
      return value;
    }
    await delay(150);
  }
  throw new Error(`Не дождались: ${label}`);
}

function copyFixture(source, target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true });
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
  copyFixture(fixtureV1, fixtureV2);
  const manifestPath = path.join(fixtureV2, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.version = '1.1.0';
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(
    path.join(fixtureV2, 'content.js'),
    "'use strict';\ndocument.documentElement.dataset.cerberusTestExtension = 'v2';\n",
    'utf8',
  );

  const server = http.createServer((request, response) => {
    if (request.url === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      '<!doctype html><html><head><title>Cerberus extension test</title></head><body><h1>Cerberus extension test</h1></body></html>',
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const pageUrl = `http://127.0.0.1:${server.address().port}/extension`;

  const logs = [];
  let app = null;
  try {
    app = await electron.launch({
      executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
      args: ['.', '--dev'],
      cwd: root,
      env: {
        ...process.env,
        CERBERUS_DATA_DIR: dataDir,
        CERBERUS_TEST: '1',
        CERBERUS_ALLOW_MULTI: '1',
      },
      timeout: 40000,
    });
    app.process().stdout.on('data', (chunk) => logs.push(`[main] ${chunk}`));
    app.process().stderr.on('data', (chunk) => logs.push(`[main] ${chunk}`));

    await waitFor(() => app.windows().length > 0, 15000, 'окно менеджера');
    const manager = app.windows().find((win) => win.url().includes('manager/index.html'));
    assert.ok(manager, 'окно менеджера найдено');

    const profiles = await app.evaluate((_electron) => {
      const test = globalThis.__cerberusTest;
      return [
        test.profileStore.create({ name: 'Работа', color: 'cedar', icon: 'briefcase' }),
        test.profileStore.create({ name: 'Личное', color: 'ocean', icon: 'user' }),
        test.profileStore.create({ name: 'Тест', color: 'amber', icon: 'flask' }),
      ].map((profile) => ({ id: profile.id, name: profile.name }));
    });
    console.log('profiles:', profiles);

    await app.evaluate(async (_electron, { profileId }) => {
      await globalThis.__cerberusTest.openProfile(profileId);
    }, { profileId: profiles[0].id });
    const browserA = await waitFor(
      () => app.windows().find((win) => win.url().includes('chrome/index.html')),
      15000,
      'окно профиля Работа',
    );
    await browserA.waitForSelector('#addressInput');

    const installed = await app.evaluate(async (_electron, { profileId, sourcePath }) => {
      const extensionManager = globalThis.__cerberusTest.extensionManager;
      return extensionManager.installForProfile(profileId, sourcePath);
    }, { profileId: profiles[0].id, sourcePath: fixtureV1 });
    console.log('installed:', installed);
    assert.match(installed.id, /^[a-p]{32}$/);
    assert.equal(installed.name, 'Cerberus Test Extension');
    assert.equal(installed.version, '1.0.0');
    assert.equal(installed.enabled, true);

    const loadedA = await app.evaluate((_electron, { profileId }) => {
      const session = globalThis.__cerberusTest.getSession(profileId);
      return session.extensions.getAllExtensions().map((extension) => ({
        id: extension.id,
        name: extension.name,
        version: extension.version,
      }));
    }, { profileId: profiles[0].id });
    console.log('loaded A:', loadedA);
    assert.ok(loadedA.some((extension) => extension.id === installed.id));

    await browserA.fill('#addressInput', pageUrl);
    await browserA.press('#addressInput', 'Enter');
    const pageState = await waitFor(async () => {
      const value = await app.evaluate(async (_electron, { profileId }) => {
        const controller = globalThis.__cerberusTest
          .getControllers()
          .find((item) => item.profile.id === profileId);
        const tab = controller ? [...controller.tabs.values()].find((item) => item.view) : null;
        if (!tab) {
          return null;
        }
        return tab.view.webContents.executeJavaScript(
          "({ marker: document.documentElement.dataset.cerberusTestExtension || null, version: document.documentElement.dataset.cerberusTestVersion || null })",
        );
      }, { profileId: profiles[0].id });
      return value && value.marker && value.version ? value : null;
    }, 15000, 'content script расширения');
    console.log('page state:', pageState);
    assert.equal(pageState.marker, 'v1');
    assert.equal(pageState.version, '1.0.0');

    await app.evaluate(async (_electron, { profileId }) => {
      await globalThis.__cerberusTest.openProfile(profileId);
    }, { profileId: profiles[1].id });
    const browserB = await waitFor(
      () =>
        app
          .windows()
          .find((win) => win.url().includes('chrome/index.html') && win !== browserA),
      15000,
      'окно профиля Личное',
    );
    await browserB.waitForSelector('#addressInput');

    const applyResults = await app.evaluate(async (_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      return controller.applyExtensionToAll(extensionId);
    }, { profileId: profiles[0].id, extensionId: installed.id });
    console.log('apply results:', applyResults);
    assert.ok(applyResults.some((result) => result.status === 'installed'));

    const loadedB = await app.evaluate((_electron, { profileId, extensionId }) => {
      const session = globalThis.__cerberusTest.getSession(profileId);
      return session.extensions.getAllExtensions().some((extension) => extension.id === extensionId);
    }, { profileId: profiles[1].id, extensionId: installed.id });
    assert.equal(loadedB, true, 'расширение загружено в профиле Личное');

    await browserB.fill('#addressInput', pageUrl);
    await browserB.press('#addressInput', 'Enter');
    const markerB = await waitFor(async () => {
      const value = await app.evaluate(async (_electron, { profileId }) => {
        const controller = globalThis.__cerberusTest
          .getControllers()
          .find((item) => item.profile.id === profileId);
        const tab = controller ? [...controller.tabs.values()].find((item) => item.view) : null;
        if (!tab) {
          return null;
        }
        return tab.view.webContents.executeJavaScript(
          "document.documentElement.dataset.cerberusTestExtension || null",
        );
      }, { profileId: profiles[1].id });
      return value || null;
    }, 10000, 'content script в профиле Личное');
    assert.equal(markerB, 'v1');

    await app.evaluate(async (_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      await controller.toggleExtension(extensionId, false);
    }, { profileId: profiles[1].id, extensionId: installed.id });
    const afterDisable = await app.evaluate((_electron, { profileId, extensionId }) => {
      const test = globalThis.__cerberusTest;
      const session = test.getSession(profileId);
      const profile = test.profileStore.get(profileId);
      return {
        loaded: session.extensions.getAllExtensions().some((item) => item.id === extensionId),
        record: profile.extensions.find((item) => item.id === extensionId),
      };
    }, { profileId: profiles[1].id, extensionId: installed.id });
    console.log('after disable:', afterDisable);
    assert.equal(afterDisable.loaded, false);
    assert.equal(afterDisable.record.enabled, false);

    await app.evaluate(async (_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      await controller.toggleExtension(extensionId, true);
    }, { profileId: profiles[1].id, extensionId: installed.id });
    const afterEnable = await app.evaluate((_electron, { profileId, extensionId }) => {
      const test = globalThis.__cerberusTest;
      return {
        loaded: test
          .getSession(profileId)
          .extensions.getAllExtensions()
          .some((item) => item.id === extensionId),
        record: test.profileStore.get(profileId).extensions.find((item) => item.id === extensionId),
      };
    }, { profileId: profiles[1].id, extensionId: installed.id });
    assert.equal(afterEnable.loaded, true);
    assert.equal(afterEnable.record.enabled, true);

    const descriptor = await app.evaluate((_electron, { profileId, extensionId }) => {
      const item = globalThis.__cerberusTest.extensionManager
        .profileList(profileId)
        .find((extension) => extension.id === extensionId);
      return item
        ? {
            icon: typeof item.icon === 'string' ? item.icon.slice(0, 24) : null,
            pinned: item.pinned,
            action: item.action,
          }
        : null;
    }, { profileId: profiles[0].id, extensionId: installed.id });
    console.log('descriptor:', descriptor);
    assert.match(descriptor.icon, /^data:image\/png;base64,/);
    assert.equal(descriptor.pinned, false);
    assert.equal(descriptor.action.canLaunch, true);
    assert.equal(descriptor.action.kind, 'popup');

    const pinned = await app.evaluate((_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      const item = controller.pinExtension(extensionId);
      return {
        item: item ? { id: item.id, pinned: item.pinned } : null,
        stored: globalThis.__cerberusTest.profileStore.get(profileId).pinnedExtensions,
        list: globalThis.__cerberusTest.extensionManager
          .pinnedList(profileId)
          .map((extension) => extension.id),
      };
    }, { profileId: profiles[0].id, extensionId: installed.id });
    console.log('pinned:', pinned);
    assert.equal(pinned.item.pinned, true);
    assert.deepEqual(pinned.stored, [installed.id]);
    assert.deepEqual(pinned.list, [installed.id]);

    const otherPinned = await app.evaluate((_electron, { profileId }) => {
      const test = globalThis.__cerberusTest;
      return {
        stored: test.profileStore.get(profileId).pinnedExtensions,
        list: test.extensionManager.pinnedList(profileId).map((extension) => extension.id),
      };
    }, { profileId: profiles[1].id });
    assert.deepEqual(otherPinned.stored, [], 'закрепление не протекает в другой профиль');
    assert.deepEqual(otherPinned.list, []);

    const pinnedBadge = await browserA.locator('#pinnedExtensions .pinned-extension').count();
    assert.equal(pinnedBadge, 1, 'закреплённая иконка появилась на панели');

    const quickAccess = await app.evaluate((_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      return controller.suggest('').find((item) => item.extensionId === extensionId) || null;
    }, { profileId: profiles[0].id, extensionId: installed.id });
    assert.ok(quickAccess, 'закреплённое расширение доступно из адресной строки');
    assert.equal(quickAccess.type, 'extension');
    assert.equal(quickAccess.canLaunch, true);

    await app.evaluate(async (_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      await controller.launchExtension(extensionId, null);
    }, { profileId: profiles[0].id, extensionId: installed.id });
    const popupWindow = await waitFor(
      () =>
        app.windows().find((win) => {
          const url = win.url();
          return url.startsWith('chrome-extension://') && url.includes('/popup.html');
        }),
      15000,
      'окно popup расширения',
    );
    await waitFor(async () => {
      const value = await app.evaluate(async (_electron, { extensionId }) => {
        const popup = _electron.BrowserWindow.getAllWindows().find((win) => {
          const url = win.webContents.getURL();
          return url.startsWith('chrome-extension://') && url.includes('/popup.html');
        });
        if (!popup || popup.webContents.isLoading()) {
          return null;
        }
        const state = await popup.webContents.executeJavaScript(
          "({ ready: document.documentElement.dataset.cerberusPopup || null, runtime: document.documentElement.dataset.cerberusRuntime || null })",
        );
        return { ...state, expected: extensionId };
      }, { extensionId: installed.id });
      return value && value.ready === 'ready' && value.runtime === value.expected ? value : null;
    }, 15000, 'popup расширения загрузился');
    const popupPrefs = await app.evaluate((_electron) => {
      const popup = _electron.BrowserWindow.getAllWindows().find((win) => {
        const url = win.webContents.getURL();
        return url.startsWith('chrome-extension://') && url.includes('/popup.html');
      });
      if (!popup) {
        return null;
      }
      const prefs = popup.webContents.getLastWebPreferences();
      return {
        sandbox: prefs.sandbox,
        contextIsolation: prefs.contextIsolation,
        nodeIntegration: prefs.nodeIntegration,
        url: popup.webContents.getURL(),
      };
    });
    console.log('popup prefs:', popupPrefs);
    assert.equal(popupPrefs.sandbox, true);
    assert.equal(popupPrefs.contextIsolation, true);
    assert.equal(popupPrefs.nodeIntegration, false);
    assert.match(popupPrefs.url, /^chrome-extension:\/\//);
    await app.evaluate((_electron) => {
      for (const win of _electron.BrowserWindow.getAllWindows()) {
        const url = win.webContents.getURL();
        if (url.startsWith('chrome-extension://') && url.includes('/popup.html')) {
          win.destroy();
        }
      }
    });

    const unpinned = await app.evaluate((_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      controller.unpinExtension(extensionId);
      return {
        stored: globalThis.__cerberusTest.profileStore.get(profileId).pinnedExtensions,
        list: globalThis.__cerberusTest.extensionManager
          .pinnedList(profileId)
          .map((extension) => extension.id),
      };
    }, { profileId: profiles[0].id, extensionId: installed.id });
    assert.deepEqual(unpinned.stored, []);
    assert.deepEqual(unpinned.list, []);

    const updateResults = await app.evaluate(async (_electron, { extensionId, sourcePath }) => {
      const extensionManager = globalThis.__cerberusTest.extensionManager;
      return extensionManager.updateShared(extensionId, sourcePath);
    }, { extensionId: installed.id, sourcePath: fixtureV2 });
    console.log('update results:', updateResults);
    const afterUpdate = await app.evaluate((_electron, { profileId, extensionId }) => {
      const test = globalThis.__cerberusTest;
      return {
        record: test.profileStore.get(profileId).extensions.find((item) => item.id === extensionId),
        loaded: test
          .getSession(profileId)
          .extensions.getAllExtensions()
          .find((item) => item.id === extensionId),
      };
    }, { profileId: profiles[0].id, extensionId: installed.id });
    console.log('after update:', afterUpdate);
    assert.equal(afterUpdate.record.version, '1.1.0');
    assert.equal(afterUpdate.loaded.version, '1.1.0');

    await app.evaluate(async (_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      await controller.removeExtension(extensionId);
    }, { profileId: profiles[1].id, extensionId: installed.id });
    const afterRemove = await app.evaluate((_electron, { profileId, extensionId }) => {
      const test = globalThis.__cerberusTest;
      return {
        record: test.profileStore.get(profileId).extensions.find((item) => item.id === extensionId),
        loaded: test
          .getSession(profileId)
          .extensions.getAllExtensions()
          .some((item) => item.id === extensionId),
      };
    }, { profileId: profiles[1].id, extensionId: installed.id });
    console.log('after remove:', afterRemove);
    assert.equal(afterRemove.record, undefined);
    assert.equal(afterRemove.loaded, false);

    const sourcePath = await app.evaluate((_electron, { profileId, extensionId }) => {
      const profile = globalThis.__cerberusTest.profileStore.get(profileId);
      return profile.extensions.find((item) => item.id === extensionId).sourcePath;
    }, { profileId: profiles[0].id, extensionId: installed.id });
    const backupPath = `${sourcePath}.bak`;
    fs.renameSync(sourcePath, backupPath);
    await app.evaluate(async (_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      await controller.toggleExtension(extensionId, false);
    }, { profileId: profiles[0].id, extensionId: installed.id });
    let toggleError = null;
    try {
      await app.evaluate(async (_electron, { profileId, extensionId }) => {
        const controller = globalThis.__cerberusTest
          .getControllers()
          .find((item) => item.profile.id === profileId);
        await controller.toggleExtension(extensionId, true);
      }, { profileId: profiles[0].id, extensionId: installed.id });
    } catch (error) {
      toggleError = error.message;
    }
    console.log('toggle error:', toggleError);
    assert.ok(toggleError, 'ошибка загрузки зафиксирована');
    const errorRecord = await app.evaluate((_electron, { profileId, extensionId }) => {
      return globalThis.__cerberusTest
        .profileStore.get(profileId)
        .extensions.find((item) => item.id === extensionId);
    }, { profileId: profiles[0].id, extensionId: installed.id });
    console.log('error record:', errorRecord);
    assert.ok(errorRecord.error);
    fs.renameSync(backupPath, sourcePath);
    await app.evaluate(async (_electron, { profileId, extensionId }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === profileId);
      await controller.retryExtension(extensionId);
    }, { profileId: profiles[0].id, extensionId: installed.id });
    const afterRetry = await app.evaluate((_electron, { profileId, extensionId }) => {
      const test = globalThis.__cerberusTest;
      return {
        record: test.profileStore.get(profileId).extensions.find((item) => item.id === extensionId),
        loaded: test
          .getSession(profileId)
          .extensions.getAllExtensions()
          .some((item) => item.id === extensionId),
      };
    }, { profileId: profiles[0].id, extensionId: installed.id });
    console.log('after retry:', afterRetry);
    assert.equal(afterRetry.record.error, null);
    assert.equal(afterRetry.loaded, true);

    const crxPath = path.join(outputDir, 'cerberus-test-extension.crx');
    const packed = writeCrx3(fixtureV1, crxPath);
    console.log('crx id:', packed.id);
    await app.evaluate(async (_electron, { profileId }) => {
      await globalThis.__cerberusTest.openProfile(profileId);
    }, { profileId: profiles[2].id });
    const browserC = await waitFor(
      () =>
        app
          .windows()
          .find(
            (win) =>
              win.url().includes('chrome/index.html') &&
              win !== browserA &&
              win !== browserB,
          ),
      15000,
      'окно профиля Тест',
    );
    await browserC.waitForSelector('#addressInput');

    const crxInstalled = await app.evaluate(async (_electron, { profileId, sourcePath }) => {
      const extensionManager = globalThis.__cerberusTest.extensionManager;
      return extensionManager.installForProfile(profileId, sourcePath);
    }, { profileId: profiles[2].id, sourcePath: crxPath });
    console.log('crx installed:', crxInstalled);
    assert.equal(crxInstalled.id, packed.id);
    const crxLoaded = await app.evaluate((_electron, { profileId, extensionId }) => {
      const session = globalThis.__cerberusTest.getSession(profileId);
      return session.extensions
        .getAllExtensions()
        .some((extension) => extension.id === extensionId);
    }, { profileId: profiles[2].id, extensionId: packed.id });
    assert.equal(crxLoaded, true, 'CRX3 установлен и загружен');

    const storeInstalled = await app.evaluate(async (_electron, { profileId, input }) => {
      const extensionManager = globalThis.__cerberusTest.extensionManager;
      return extensionManager.installFromStore(input, profileId);
    }, { profileId: profiles[2].id, input: storeId });
    console.log('store installed:', {
      id: storeInstalled.id,
      name: storeInstalled.name,
      version: storeInstalled.version,
    });
    assert.equal(storeInstalled.id, storeId);
    const storeLoaded = await app.evaluate((_electron, { profileId, extensionId }) => {
      const session = globalThis.__cerberusTest.getSession(profileId);
      return session.extensions
        .getAllExtensions()
        .some((extension) => extension.id === extensionId);
    }, { profileId: profiles[2].id, extensionId: storeId });
    assert.equal(storeLoaded, true, 'расширение Chrome Web Store загружено');

    const finalState = await app.evaluate((_electron) => {
      const test = globalThis.__cerberusTest;
      return test.profileStore.list().map((profile) => ({
        name: profile.name,
        extensions: profile.extensions.map((extension) => ({
          id: extension.id,
          version: extension.version,
          enabled: extension.enabled,
          error: extension.error || null,
        })),
      }));
    });
    console.log('final:', JSON.stringify(finalState, null, 2));
    for (const profile of finalState) {
      const ids = profile.extensions.map((extension) => extension.id);
      assert.equal(new Set(ids).size, ids.length, 'нет дублей расширений');
    }
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
    server.close();
    if (logs.length) {
      console.log('logs:', logs.join('').slice(0, 4000));
    }
  }
}

main().catch((error) => {
  console.error('EXTENSION TEST FAILED', error);
  process.exitCode = 1;
});
