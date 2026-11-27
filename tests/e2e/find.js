'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-find');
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

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const server = http.createServer((request, response) => {
    if (request.url === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><head><title>Поиск Cerberus</title></head><body>` +
        `<h1>Страница для поиска</h1>` +
        `<p>Cerberus один</p>` +
        `<p>Cerberus два</p>` +
        `<p>Cerberus три</p>` +
        `<p>Cerberus четыре</p>` +
        `<p>Cerberus пять</p>` +
        `</body></html>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const testUrl = `http://127.0.0.1:${server.address().port}/find`;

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
        name: 'Поиск',
        color: 'cyan',
        icon: 'test',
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
    await browser.fill('#addressInput', testUrl);
    await browser.press('#addressInput', 'Enter');
    await waitFor(
      () =>
        app.evaluate((_electron, { id, testUrl }) => {
          const controller = globalThis.__cerberusTest
            .getControllers()
            .find((item) => item.profile.id === id);
          const tab = controller.activeTab();
          return Boolean(tab && tab.url === testUrl && !tab.loading);
        }, { id: profile.id, testUrl }),
      20000,
      'загрузка страницы',
    );

    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.showFindBar();
    }, profile.id);
    await browser.waitForSelector('#findbar:not(.hidden)');
    const boundsOpen = await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      return { y: controller.viewBounds().y, findBarHeight: controller.findBarHeight };
    }, profile.id);
    if (boundsOpen.y !== 130 || boundsOpen.findBarHeight !== 44) {
      throw new Error(`Неверные границы при поиске: ${JSON.stringify(boundsOpen)}`);
    }

    await browser.fill('#findInput', 'Cerberus');
    await browser.waitForFunction(
      () => document.getElementById('findCount').textContent === '1/5',
      null,
      { timeout: 10000 },
    );
    await browser.screenshot({ path: path.join(root, '.test-output', 'find-bar.png') });

    await browser.press('#findInput', 'Enter');
    await browser.waitForFunction(
      () => document.getElementById('findCount').textContent === '2/5',
      null,
      { timeout: 10000 },
    );

    await browser.press('#findInput', 'Shift+Enter');
    await browser.waitForFunction(
      () => document.getElementById('findCount').textContent === '1/5',
      null,
      { timeout: 10000 },
    );

    await browser.click('#findCloseBtn');
    await browser.waitForFunction(() =>
      document.getElementById('findbar').classList.contains('hidden'),
    );
    const boundsClosed = await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      return { y: controller.viewBounds().y, findBarHeight: controller.findBarHeight };
    }, profile.id);
    if (boundsClosed.y !== 86 || boundsClosed.findBarHeight !== 0) {
      throw new Error(`Неверные границы после поиска: ${JSON.stringify(boundsClosed)}`);
    }

    const zoomIn = await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.zoomPage('in');
      const tab = controller.activeTab();
      return {
        zoom: tab.zoom,
        factor: tab.view.webContents.getZoomFactor(),
      };
    }, profile.id);
    if (zoomIn.zoom !== 1.1 || Math.abs(zoomIn.factor - 1.1) > 0.01) {
      throw new Error(`Неверный масштаб: ${JSON.stringify(zoomIn)}`);
    }

    const zoomReset = await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.zoomPage('reset');
      return controller.activeTab().zoom;
    }, profile.id);
    if (zoomReset !== 1) {
      throw new Error(`Масштаб не сброшен: ${zoomReset}`);
    }

    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.showFindBar();
    }, profile.id);
    await browser.waitForSelector('#findbar:not(.hidden)');
    await browser.fill('#findInput', 'Cerberus');
    await browser.waitForFunction(
      () => document.getElementById('findCount').textContent === '1/5',
      null,
      { timeout: 10000 },
    );
    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.newTab();
    }, profile.id);
    await browser.waitForFunction(() =>
      document.getElementById('findbar').classList.contains('hidden'),
    );

    console.log('FIND TEST PASSED');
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
  console.error('FIND TEST FAILED', error);
  process.exitCode = 1;
});
