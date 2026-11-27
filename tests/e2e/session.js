'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-session');
const executablePath = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');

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

function electronPids() {
  try {
    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', "(Get-Process electron -ErrorAction SilentlyContinue).Id -join ','"],
      { encoding: 'utf8' },
    );
    return new Set(
      output
        .trim()
        .split(',')
        .filter(Boolean)
        .map((value) => Number(value)),
    );
  } catch {
    return new Set();
  }
}

async function launch() {
  const app = await electron.launch({
    executablePath,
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
  await waitFor(
    () => app.windows().some((win) => win.url().includes('manager/index.html')),
    20000,
    'окно менеджера',
  );
  return app;
}

async function openProfile(app, profileId) {
  await app.evaluate(async (_electron, { id }) => {
    await globalThis.__cerberusTest.openProfile(id);
  }, { id: profileId });
  const browser = await waitFor(
    () => app.windows().find((win) => win.url().includes('chrome/index.html')),
    20000,
    'окно профиля',
  );
  await browser.waitForSelector('#addressInput');
  return browser;
}

async function controllerState(app, profileId) {
  return app.evaluate((_electron, { id }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    if (!controller) {
      return null;
    }
    return {
      windowCount: globalThis.__cerberusTest
        .getControllers()
        .filter((item) => item.profile.id === id).length,
      activeTabId: controller.activeTabId,
      activeUrl: controller.activeTab() ? controller.activeTab().url : null,
      groups: controller.groups,
      tabs: [...controller.tabs.values()].map((tab) => ({
        id: tab.id,
        url: tab.url,
        title: tab.title,
        pinned: Boolean(tab.pinned),
        groupId: tab.groupId || null,
        hasView: Boolean(tab.view),
        loading: Boolean(tab.loading),
      })),
    };
  }, { id: profileId });
}

function readSession(profileId) {
  const file = path.join(dataDir, 'profiles', profileId, 'session.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const baseline = electronPids();

  const server = http.createServer((request, response) => {
    const page = request.url === '/b' ? 'B' : 'A';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><head><title>Страница ${page}</title></head><body><h1>Страница ${page}</h1></body></html>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const urlA = `http://127.0.0.1:${server.address().port}/a`;
  const urlB = `http://127.0.0.1:${server.address().port}/b`;

  let app = null;
  let firstPid = null;
  try {
    app = await launch();
    const profile = await app.evaluate((_electron) => {
      return globalThis.__cerberusTest.profileStore.create({
        name: 'Сессия',
        color: 'cedar',
        icon: 'briefcase',
      });
    });
    const profileId = profile.id;
    const browser = await openProfile(app, profileId);

    const built = await app.evaluate(async (_electron, { id, pageA, pageB }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.navigateToUrl(pageA);
      const started = Date.now();
      while (Date.now() - started < 10000) {
        const tab = controller.activeTab();
        if (tab && !tab.loading && tab.url === pageA) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const tabA = controller.activeTab();
      controller.togglePin(tabA.id);
      const tabB = controller.addTab({ url: pageB, activate: true });
      const startedB = Date.now();
      while (Date.now() - startedB < 10000) {
        if (tabB.url === pageB && !tabB.loading) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const group = controller.createGroup(tabB.id, 'Тестовая', '#2b6cb0');
      controller.activateTab(tabB.id, { focus: false });
      return {
        tabA: tabA.id,
        tabB: tabB.id,
        group,
        order: [...controller.tabs.keys()],
      };
    }, { id: profileId, pageA: urlA, pageB: urlB });
    console.log('built:', built);
    assert.ok(built.group && built.group.id);
    await delay(1200);

    const beforeClose = await controllerState(app, profileId);
    assert.equal(beforeClose.tabs.length, 2);
    assert.equal(beforeClose.tabs[0].id, built.tabA);
    assert.equal(beforeClose.tabs[0].pinned, true);
    assert.equal(beforeClose.tabs[1].id, built.tabB);
    assert.equal(beforeClose.tabs[1].groupId, built.group.id);
    assert.equal(beforeClose.activeTabId, built.tabB);

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.closeProfile(id);
    }, { id: profileId });
    await waitFor(
      () =>
        app.evaluate((_electron, { id }) => {
          return globalThis.__cerberusTest
            .getControllers()
            .filter((item) => item.profile.id === id).length === 0;
        }, { id: profileId }),
      10000,
      'закрытие профиля',
    );

    const closedSession = readSession(profileId);
    assert.equal(closedSession.cleanExit, true);
    assert.equal(closedSession.windows.length, 1);
    assert.equal(closedSession.windows[0].tabs.length, 2);
    assert.equal(closedSession.windows[0].tabs[0].pinned, true);
    assert.equal(closedSession.windows[0].tabs[1].groupId, built.group.id);
    assert.equal(closedSession.windows[0].groups[0].name, 'Тестовая');

    await openProfile(app, profileId);
    const restored = await waitFor(
      async () => {
        const state = await controllerState(app, profileId);
        return state && state.activeUrl === urlB && !state.tabs.some((tab) => tab.loading)
          ? state
          : null;
      },
      15000,
      'восстановление сессии',
    );
    console.log('restored:', restored);
    assert.equal(restored.tabs.length, 2);
    assert.equal(restored.tabs[0].pinned, true);
    assert.equal(restored.tabs[0].url, urlA);
    assert.equal(restored.tabs[1].groupId, built.group.id);
    assert.equal(restored.activeUrl, urlB);
    assert.equal(restored.groups[0].name, 'Тестовая');
    assert.equal(restored.tabs[0].hasView, false, 'неактивная вкладка не загружается сразу');
    assert.equal(restored.tabs[1].hasView, true, 'активная вкладка загружена');

    firstPid = app.process().pid;
    await delay(1200);
    const crashedSession = readSession(profileId);
    assert.equal(crashedSession.cleanExit, false);

    execFileSync('taskkill.exe', ['/PID', String(firstPid), '/T', '/F'], { stdio: 'ignore' });
    await delay(2000);
    try {
      await app.close();
    } catch {
      // Процесс уже завершён принудительно.
    }
    app = null;

    app = await launch();
    const dialogCalls = await app.evaluate((_electron) => {
      const { dialog } = _electron;
      globalThis.__cerberusDialogResponse = 0;
      globalThis.__cerberusDialogCalls = [];
      dialog.showMessageBox = async (...args) => {
        const options = args.length > 1 ? args[1] : args[0];
        globalThis.__cerberusDialogCalls.push(options.title || '');
        return { response: globalThis.__cerberusDialogResponse, checkboxChecked: false };
      };
      return true;
    });
    assert.equal(dialogCalls, true);

    await openProfile(app, profileId);
    const recovered = await waitFor(
      async () => {
        const state = await controllerState(app, profileId);
        return state && state.activeUrl === urlB && !state.tabs.some((tab) => tab.loading)
          ? state
          : null;
      },
      15000,
      'восстановление после сбоя',
    );
    console.log('recovered:', recovered);
    assert.equal(recovered.tabs.length, 2);
    assert.equal(recovered.tabs[0].pinned, true);
    assert.equal(recovered.activeUrl, urlB);
    const calls = await app.evaluate((_electron) => globalThis.__cerberusDialogCalls);
    assert.deepEqual(calls, ['Восстановление сессии']);
    const recoveryFiles = fs.readdirSync(path.join(dataDir, 'recovery'));
    assert.ok(recoveryFiles.length >= 1, 'копия сессии сохранена в recovery');

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.closeProfile(id);
    }, { id: profileId });
    await app.evaluate((_electron, { id }) => {
      const runtime = globalThis.__cerberusTest.getRuntime(id);
      runtime.sessionStore.data.cleanExit = false;
      globalThis.__cerberusDialogResponse = 1;
    }, { id: profileId });
    await openProfile(app, profileId);
    const fresh = await waitFor(
      async () => {
        const state = await controllerState(app, profileId);
        return state && state.tabs.length === 1 ? state : null;
      },
      15000,
      'новая сессия после отказа от восстановления',
    );
    console.log('fresh:', fresh);
    assert.equal(fresh.tabs.length, 1);
    assert.equal(fresh.tabs[0].url, 'cerberus://newtab/');

    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(2500);
    try {
      await app.close();
    } catch {
      // Приложение уже завершилось штатно.
    }
    app = null;

    const remaining = [...electronPids()].filter((pid) => !baseline.has(pid));
    assert.deepEqual(remaining, [], 'после выхода не осталось процессов Electron');
    console.log('session test passed');
  } finally {
    server.close();
    if (app) {
      await app.close().catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error('SESSION TEST FAILED', error);
  process.exitCode = 1;
});
