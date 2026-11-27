'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');

async function waitFor(check, label) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) {
      return value;
    }
    await delay(100);
  }
  throw new Error(`Не дождались: ${label}`);
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-fullscreen-'));
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><style>#player:fullscreen { background: #156840; }</style>
      <div id="player">
        <button onclick="document.getElementById('player').requestFullscreen()">Полный экран</button>
      </div>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  let app;
  try {
    app = await electron.launch({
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
    await app.firstWindow();
    await app.evaluate(async () => {
      const test = globalThis.__cerberusTest;
      const profile = test.profileStore.create({ name: 'Полный экран', color: 'cyan' });
      await test.openProfile(profile.id);
    });
    const browser = await waitFor(
      () => app.windows().find((win) => win.url().includes('chrome/index.html')),
      'окно профиля',
    );
    const url = `http://127.0.0.1:${server.address().port}/`;
    await browser.fill('#addressInput', url);
    await browser.press('#addressInput', 'Enter');
    const state = () => app.evaluate(async ({ screen }) => {
      const [controller] = globalThis.__cerberusTest.getControllers();
      const { win } = controller;
      const tab = controller.activeTab();
      const [width, height] = win.getContentSize();
      return {
        url: tab.url,
        loading: tab.loading,
        native: win.isFullScreen(),
        windowBounds: win.getBounds(),
        displayBounds: screen.getDisplayMatching(win.getBounds()).bounds,
        page: tab.view?.getBounds(),
        viewport: { x: 0, y: 0, width, height },
        html: await tab.view?.webContents.executeJavaScript('Boolean(document.fullscreenElement)'),
      };
    });
    const normal = await waitFor(async () => {
      const current = await state();
      return current.url === url && !current.loading && current;
    }, 'загрузка страницы');
    assert.ok(normal.page.y > 0);

    const runInPage = (script) => app.evaluate((_electron, code) => {
      const [controller] = globalThis.__cerberusTest.getControllers();
      return controller.activeTab().view.webContents.executeJavaScript(code, true);
    }, script);
    const pressPageKey = (keyCode, modifiers = []) => app.evaluate((_electron, input) => {
      const [controller] = globalThis.__cerberusTest.getControllers();
      const { webContents } = controller.activeTab().view;
      webContents.focus();
      webContents.sendInputEvent({ ...input, type: 'keyDown' });
      webContents.sendInputEvent({ ...input, type: 'keyUp' });
    }, { keyCode, modifiers });

    await runInPage("document.querySelector('#player button').click()");
    const htmlFull = await waitFor(async () => {
      const current = await state();
      return current.html && current.native && current;
    }, 'полноэкранный режим плеера');
    assert.deepEqual(htmlFull.windowBounds, htmlFull.displayBounds);
    assert.deepEqual(htmlFull.page, htmlFull.viewport);
    await browser.locator('.toolbar').waitFor({ state: 'hidden' });

    await pressPageKey('Escape');
    await waitFor(async () => {
      const current = await state();
      return !current.html && !current.native && current.page.y === normal.page.y;
    }, 'выход из полноэкранного режима по Escape');
    await browser.locator('.toolbar').waitFor({ state: 'visible' });

    await runInPage("document.getElementById('player').requestFullscreen()");
    await waitFor(async () => (await state()).html, 'повторный вход в режим плеера');
    await pressPageKey('F11');
    await waitFor(async () => {
      const current = await state();
      return !current.html && !current.native;
    }, 'выход из режима плеера по F11');

    await pressPageKey('F11');
    const windowFull = await waitFor(async () => {
      const current = await state();
      return current.native && current.viewport.height === current.displayBounds.height && current;
    }, 'полноэкранный режим браузера по F11');
    assert.deepEqual(windowFull.page, windowFull.viewport);
    await browser.locator('.toolbar').waitFor({ state: 'hidden' });

    await runInPage("document.getElementById('player').requestFullscreen()");
    await waitFor(async () => (await state()).html, 'режим плеера внутри полноэкранного окна');
    await runInPage('document.exitFullscreen()');
    const afterPlayer = await state();
    assert.equal(afterPlayer.native, true);
    assert.deepEqual(afterPlayer.page, afterPlayer.viewport);

    await pressPageKey('F11');
    await waitFor(async () => {
      const current = await state();
      return !current.native && current.page.y === normal.page.y;
    }, 'возврат из полноэкранного режима браузера');
    await browser.locator('.toolbar').waitFor({ state: 'visible' });

    await pressPageKey('F11');
    await browser.locator('.toolbar').waitFor({ state: 'hidden' });
    await pressPageKey('F', ['control']);
    await browser.locator('#findInput').waitFor({ state: 'visible', timeout: 5000 });
    await browser.click('#findCloseBtn');

    await pressPageKey('F11');
    await browser.locator('.toolbar').waitFor({ state: 'hidden' });
    await pressPageKey('L', ['control']);
    await browser.locator('#addressInput:focus').waitFor({ timeout: 5000 });

    await runInPage("document.getElementById('player').requestFullscreen()");
    await waitFor(async () => (await state()).html, 'режим плеера перед открытием вкладки');
    await pressPageKey('T', ['control']);
    await browser.locator('#newtabInput').waitFor({ state: 'visible' });
    await browser.locator('.toolbar').waitFor({ state: 'visible', timeout: 5000 });
    console.log('FULLSCREEN TEST PASSED');
  } finally {
    await app?.close().catch(() => {});
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

main().catch((error) => {
  console.error('FULLSCREEN TEST FAILED', error);
  process.exitCode = 1;
});
