'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-windows');
const executablePath = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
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

function chromeWindows(app) {
  return app.windows().filter((win) => win.url().includes('chrome/index.html'));
}

async function controllers(app, profileId) {
  return app.evaluate((_electron, { id }) => {
    return globalThis.__cerberusTest
      .getControllers()
      .filter((item) => item.profile.id === id)
      .map((controller) => ({
        windowId: controller.windowId,
        activeTabId: controller.activeTabId,
        tabs: [...controller.tabs.values()].map((tab) => ({
          id: tab.id,
          url: tab.url,
          title: tab.title,
          loading: Boolean(tab.loading),
        })),
      }));
  }, { id: profileId });
}

async function waitForUrl(app, profileId, url) {
  return waitFor(
    async () => {
      const list = await controllers(app, profileId);
      return list.find((controller) =>
        controller.tabs.some((tab) => tab.url === url && !tab.loading),
      );
    },
    15000,
    `загрузка ${url}`,
  );
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const server = http.createServer((request, response) => {
    const name = request.url === '/b' ? 'B' : 'A';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><head><title>Окно ${name}</title></head><body><h1>Окно ${name}</h1></body></html>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const urlA = `http://127.0.0.1:${server.address().port}/a`;
  const urlB = `http://127.0.0.1:${server.address().port}/b`;

  let app = null;
  try {
    app = await launch();
    const profile = await app.evaluate((_electron) => {
      return globalThis.__cerberusTest.profileStore.create({
        name: 'Два окна',
        color: 'ocean',
        icon: 'layers',
      });
    });
    const profileId = profile.id;

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.openProfile(id);
    }, { id: profileId });
    await waitFor(() => chromeWindows(app).length === 1, 20000, 'первое окно');

    await app.evaluate(async (_electron, { id, url }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.navigateToUrl(url);
    }, { id: profileId, url: urlA });
    await waitForUrl(app, profileId, urlA);

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.openProfile(id, { newWindow: true });
    }, { id: profileId });
    await waitFor(() => chromeWindows(app).length === 2, 20000, 'второе окно');

    await app.evaluate(async (_electron, { id, url }) => {
      const controller = [...globalThis.__cerberusTest.getControllers()]
        .filter((item) => item.profile.id === id)
        .pop();
      controller.navigateToUrl(url);
    }, { id: profileId, url: urlB });
    await waitForUrl(app, profileId, urlB);
    await delay(800);

    const before = await controllers(app, profileId);
    assert.equal(before.length, 2, 'два окна открыты');
    const beforeUrls = before.map((controller) => controller.tabs.map((tab) => tab.url).sort());
    assert.deepEqual(beforeUrls.sort(), [[urlA], [urlB]].sort());

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.closeProfile(id);
    }, { id: profileId });
    await waitFor(
      () => controllers(app, profileId).then((list) => list.length === 0),
      15000,
      'закрытие профиля',
    );

    const session = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'profiles', profileId, 'session.json'), 'utf8'),
    );
    assert.equal(session.windows.length, 2, 'в сессии два окна');
    const savedUrls = session.windows.map((win) => win.tabs.map((tab) => tab.url).sort());
    assert.deepEqual(savedUrls.sort(), [[urlA], [urlB]].sort());

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.openProfile(id);
    }, { id: profileId });
    await waitFor(() => chromeWindows(app).length === 2, 20000, 'два окна после восстановления');
    const restored = await waitFor(
      async () => {
        const list = await controllers(app, profileId);
        const allLoaded = list.every((controller) =>
          controller.tabs.every((tab) => !tab.loading),
        );
        return list.length === 2 && allLoaded ? list : null;
      },
      15000,
      'восстановление двух окон',
    );
    assert.equal(restored.length, 2);
    const restoredUrls = restored.map((controller) =>
      controller.tabs.map((tab) => tab.url).sort(),
    );
    assert.deepEqual(restoredUrls.sort(), [[urlA], [urlB]].sort());
    console.log('WINDOWS TEST PASSED');

    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(2000);
    await app.close().catch(() => {});
    app = null;
  } finally {
    server.close();
    if (app) {
      await app.close().catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error('WINDOWS TEST FAILED', error);
  process.exitCode = 1;
});
