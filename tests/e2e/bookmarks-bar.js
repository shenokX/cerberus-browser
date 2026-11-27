'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-bookmarks-bar');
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

function controllerCall(app, profileId, script) {
  return app.evaluate(
    async (_electron, { id, source }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      return new Function('controller', source)(controller);
    },
    { id: profileId, source: script },
  );
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><head><title>Тест</title></head><body><p>Страница для панели закладок</p></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const testUrl = `http://127.0.0.1:${server.address().port}/`;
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
    await waitFor(
      () => app.windows().some((win) => win.url().includes('manager/index.html')),
      20000,
      'окно менеджера',
    );

    const profile = await app.evaluate(() => {
      return globalThis.__cerberusTest.profileStore.create({
        name: 'Закладки',
        color: 'cyan',
        icon: 'study',
      });
    });
    await app.evaluate(async (_electron, id) => {
      await globalThis.__cerberusTest.openProfile(id);
    }, profile.id);

    const browser = await waitFor(
      () => app.windows().find((win) => win.url().includes('chrome/index.html')),
      20000,
      'окно профиля',
    );
    await browser.waitForSelector('#addressInput');

    await controllerCall(
      app,
      profile.id,
      `controller.bookmarkStore.add('https://example.com/one', 'Первый сайт');
       controller.bookmarkStore.add('https://example.com/two', 'Второй сайт');
       controller.pushState(true);
       return true;`,
    );
    await delay(400);

    const hidden = await controllerCall(
      app,
      profile.id,
      `return {
        y: controller.viewBounds().y,
        setting: controller.appStore.settings.bookmarksBar,
      };`,
    );
    if (hidden.y !== 86 || hidden.setting !== false) {
      throw new Error(`До включения панели: ${JSON.stringify(hidden)}`);
    }

    await controllerCall(
      app,
      profile.id,
      `controller.toggleBookmarksBar();
       return true;`,
    );
    await browser.waitForSelector('#bookmarksBar:not(.hidden)');
    await delay(300);

    const shown = await controllerCall(
      app,
      profile.id,
      `return {
        y: controller.viewBounds().y,
        setting: controller.appStore.settings.bookmarksBar,
      };`,
    );
    if (shown.y !== 120 || shown.setting !== true) {
      throw new Error(`После включения панели: ${JSON.stringify(shown)}`);
    }

    const chips = await browser.locator('.bookmark-chip').count();
    if (chips !== 2) {
      throw new Error(`Закладок в панели: ${chips}`);
    }
    const label = await browser
      .locator('.bookmark-chip:has-text("Первый сайт")')
      .count();
    if (label !== 1) {
      throw new Error('В панели нет закладки с названием');
    }

    const attr = await browser.evaluate(
      () => document.documentElement.dataset.bookmarksBar,
    );
    if (attr !== 'true') {
      throw new Error(`Атрибут панели: ${attr}`);
    }
    const viewport = await browser.evaluate(() => window.innerHeight);
    const surface = await browser.evaluate(
      () => document.querySelector('.surface').getBoundingClientRect().height,
    );
    if (Math.abs(viewport - 120 - surface) > 1) {
      throw new Error(`Высота области с панелью: ${surface} при окне ${viewport}`);
    }

    await browser.fill('#addressInput', testUrl);
    await browser.press('#addressInput', 'Enter');
    await waitFor(
      () =>
        controllerCall(
          app,
          profile.id,
          `const tab = controller.activeTab();
           return Boolean(tab && tab.url === ${JSON.stringify(testUrl)} && !tab.loading);`,
        ),
      20000,
      'загрузка страницы',
    );

    await controllerCall(
      app,
      profile.id,
      `controller.showFindBar();
       return true;`,
    );
    await browser.waitForSelector('#findbar:not(.hidden)');
    await delay(300);
    const withFind = await controllerCall(
      app,
      profile.id,
      'return controller.viewBounds().y;',
    );
    if (withFind !== 164) {
      throw new Error(`Панель и поиск: ${withFind}`);
    }
    const surfaceFind = await browser.evaluate(
      () => document.querySelector('.surface').getBoundingClientRect().height,
    );
    if (Math.abs(viewport - 164 - surfaceFind) > 1) {
      throw new Error(`Высота области с поиском: ${surfaceFind} при окне ${viewport}`);
    }
    await browser.click('#findCloseBtn');

    await controllerCall(
      app,
      profile.id,
      `controller.toggleBookmarksBar();
       return true;`,
    );
    await browser.waitForFunction(() =>
      document.getElementById('bookmarksBar').classList.contains('hidden'),
    );
    await delay(300);
    const after = await controllerCall(
      app,
      profile.id,
      `return {
        y: controller.viewBounds().y,
        setting: controller.appStore.settings.bookmarksBar,
      };`,
    );
    if (after.y !== 86 || after.setting !== false) {
      throw new Error(`После выключения панели: ${JSON.stringify(after)}`);
    }

    console.log('BOOKMARKS BAR TEST PASSED');
    await app.evaluate((_electron) =>
      globalThis.__cerberusTest.requestQuit({ skipDownloads: true }),
    );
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
  console.error('BOOKMARKS BAR TEST FAILED', error);
  process.exitCode = 1;
});
