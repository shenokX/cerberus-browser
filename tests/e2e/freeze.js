'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-freeze');
const shotDir = path.join(root, '.test-output');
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
      return new Function('controller', `return (async () => {${source}})();`)(controller);
    },
    { id: profileId, source: script },
  );
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(shotDir, { recursive: true });

  const server = http.createServer((request, response) => {
    if (request.url === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    const tall = '<div style="height:1800px">' + 'Прокрутка '.repeat(80) + '</div>';
    const form =
      '<form><input id="note" name="note" autocomplete="off"><button type="submit">Отправить</button></form>';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><head><title>Страница ${request.url}</title></head><body><h1>Страница ${request.url}</h1>${form}${tall}</body></html>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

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
        name: 'Заморозка',
        color: 'violet',
        icon: 'code',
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
    await delay(500);

    const firstId = await controllerCall(
      app,
      profile.id,
      `controller.navigate(${JSON.stringify(`http://127.0.0.1:${port}/first`)});
       return controller.activeTab().id;`,
    );
    await waitFor(
      () =>
        controllerCall(
          app,
          profile.id,
          `const tab = controller.tabs.get(${JSON.stringify(firstId)});
           return Boolean(tab && !tab.loading && tab.view && tab.title.includes('first'));`,
        ),
      15000,
      'загрузка первой вкладки',
    );

    const secondId = await controllerCall(
      app,
      profile.id,
      `const tab = controller.addTab({ url: ${JSON.stringify(`http://127.0.0.1:${port}/second`)}, activate: true });
       return tab.id;`,
    );
    await waitFor(
      () =>
        controllerCall(
          app,
          profile.id,
          `const tab = controller.tabs.get(${JSON.stringify(secondId)});
           return Boolean(tab && !tab.loading && tab.view && tab.title.includes('second'));`,
        ),
      15000,
      'загрузка второй вкладки',
    );

    await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(firstId)});
       controller.activateTab(tab.id);
       tab.view.webContents.executeJavaScript('window.scrollTo(0, 640)');
       return true;`,
    );
    await delay(700);

    const before = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(firstId)});
       return { scrollY: tab.scrollY, hasView: Boolean(tab.view), frozen: tab.frozen };`,
    );
    if (before.scrollY < 500) {
      throw new Error(`Прокрутка не отслеживается: ${JSON.stringify(before)}`);
    }

    await controllerCall(
      app,
      profile.id,
      `controller.activateTab(${JSON.stringify(secondId)});
       return true;`,
    );
    await delay(300);

    const dirtyGuard = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(firstId)});
       tab.formDirty = true;
       const result = await controller.freezeTab(tab, 'manual');
       const frozen = tab.frozen;
       tab.formDirty = false;
       return { result, frozen };`,
    );
    if (dirtyGuard.result !== false || dirtyGuard.frozen !== false) {
      throw new Error(`Вкладка с формой заморожена: ${JSON.stringify(dirtyGuard)}`);
    }

    const frozen = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(firstId)});
       const result = await controller.freezeTab(tab, 'manual');
       return {
         result,
         frozen: tab.frozen,
         hasView: Boolean(tab.view),
         entries: tab.navigation ? tab.navigation.entries.length : 0,
         index: tab.navigation ? tab.navigation.index : -1,
       };`,
    );
    if (!frozen.result || !frozen.frozen || frozen.hasView || frozen.entries < 1) {
      throw new Error(`Заморозка не сработала: ${JSON.stringify(frozen)}`);
    }
    await waitFor(
      () => browser.evaluate(() => Boolean(document.querySelector('.tab.is-frozen'))),
      5000,
      'метка спящей вкладки',
    );
    await browser.screenshot({ path: path.join(shotDir, 'browser-frozen.png') });

    const restored = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(firstId)});
       controller.activateTab(tab.id);
       return true;`,
    );
    if (!restored) {
      throw new Error('Не удалось активировать вкладку');
    }
    await waitFor(
      () =>
        controllerCall(
          app,
          profile.id,
          `const tab = controller.tabs.get(${JSON.stringify(firstId)});
           return Boolean(tab && !tab.frozen && tab.view && !tab.loading && tab.title.includes('first'));`,
        ),
      15000,
      'разморозка вкладки',
    );
    const scrollAfter = await waitFor(
      async () => {
        const value = await controllerCall(
          app,
          profile.id,
          `const tab = controller.tabs.get(${JSON.stringify(firstId)});
           return tab.view.webContents.executeJavaScript('Math.round(window.scrollY)');`,
        );
        return value >= 500 ? value : null;
      },
      10000,
      'восстановление прокрутки',
    );
    if (scrollAfter < 500) {
      throw new Error(`Прокрутка не восстановилась: ${scrollAfter}`);
    }

    const suggestions = await controllerCall(
      app,
      profile.id,
      `return controller.suggest('first');`,
    );
    if (!Array.isArray(suggestions) || suggestions.length === 0) {
      throw new Error('Подсказки адресной строки пусты');
    }

    await controllerCall(
      app,
      profile.id,
      `const tab = controller.activeTab();
       tab.view.webContents.executeJavaScript('window.scrollTo(0, 0)');
       return true;`,
    );
    await delay(300);
    await browser.click('#addressInput');
    await browser.fill('#addressInput', 'first');
    await waitFor(
      () => browser.locator('#addressSuggestions .suggestion').count(),
      5000,
      'подсказки в адресной строке',
    );
    await browser.press('#addressInput', 'ArrowDown');
    const selectedValue = await browser.inputValue('#addressInput');
    if (!selectedValue.includes('first')) {
      throw new Error(`Подсказка не выбирается: ${selectedValue}`);
    }
    await browser.screenshot({ path: path.join(shotDir, 'browser-suggestions.png') });
    await browser.press('#addressInput', 'Escape');
    await delay(300);

    const errorTab = await controllerCall(
      app,
      profile.id,
      `const tab = controller.addTab({ url: 'http://127.0.0.1:1/', activate: true });
       return tab.id;`,
    );
    await waitFor(
      () =>
        controllerCall(
          app,
          profile.id,
          `const tab = controller.tabs.get(${JSON.stringify(errorTab)});
           return Boolean(tab && tab.error);`,
        ),
      20000,
      'страница ошибки',
    );
    await waitFor(
      () => browser.evaluate(() => !document.getElementById('errorPage').classList.contains('hidden')),
      5000,
      'видимая страница ошибки',
    );
    const errorText = await browser.locator('#errorPage').innerText();
    if (!errorText.includes('Повторить') && !errorText.includes('Проверить снова')) {
      throw new Error(`Нет кнопки повтора: ${errorText}`);
    }
    await browser.screenshot({ path: path.join(shotDir, 'browser-error.png') });

    const saved = await controllerCall(
      app,
      profile.id,
      `controller.saveWindowState(true);
       const entry = controller.sessionStore.data.windows.find((item) => item.id === controller.windowId);
       const tab = entry.tabs.find((item) => item.id === ${JSON.stringify(firstId)});
       return { entries: tab && tab.navigation ? tab.navigation.entries.length : 0, scrollY: tab ? tab.scrollY : 0 };`,
    );
    if (!saved.entries) {
      throw new Error(`История вкладки не сохраняется: ${JSON.stringify(saved)}`);
    }

    // Регрессия: закрыть окно профиля, дождаться заморозки и снова открыть
    // профиль из менеджера. Активная вкладка должна сразу отрисоваться.
    // Прокрутку и историю проверяет тест заморозки вкладки выше.
    await controllerCall(
      app,
      profile.id,
      `controller.activateTab(${JSON.stringify(firstId)});
       return true;`,
    );
    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.win.close();
    }, profile.id);
    await waitFor(
      () =>
        app.evaluate(
          (_electron, id) =>
            globalThis.__cerberusTest
              .getControllers()
              .every((item) => item.profile.id !== id),
          profile.id,
        ),
      10000,
      'закрытие окна профиля',
    );
    await waitFor(
      () =>
        app.evaluate(
          (_electron, id) => globalThis.__cerberusTest.profileStore.get(id).frozen === true,
          profile.id,
        ),
      10000,
      'заморозка профиля',
    );

    await app.evaluate(async (_electron, id) => {
      await globalThis.__cerberusTest.openProfile(id);
    }, profile.id);
    let lastReopened = null;
    let reopened = null;
    try {
      reopened = await waitFor(
        async () => {
          const value = await controllerCall(
            app,
            profile.id,
            `const tab = controller.activeTab();
             if (!tab || !tab.view || tab.view.webContents.isDestroyed() || tab.loading) {
               return null;
             }
             const page = await tab.view.webContents.executeJavaScript(
               '({ href: location.href, heading: document.querySelector("h1")?.textContent || "" })',
             );
             const others = [...controller.tabs.values()].filter((item) => item.id !== tab.id);
             return {
               activeId: tab.id,
               activeUrl: tab.url,
               visible: tab.view.getVisible(),
               child: controller.win.contentView.children.includes(tab.view),
               bounds: tab.view.getBounds(),
               page,
               otherViews: others.map((item) => Boolean(item.view)),
               otherFrozen: others.map((item) => Boolean(item.frozen)),
             };`,
          );
          lastReopened = value;
          return value &&
            value.visible &&
            value.child &&
            value.page.href.includes('/first') &&
            value.page.heading.includes('/first')
            ? value
            : null;
        },
        15000,
        'видимая и загруженная активная вкладка после повторного открытия',
      );
    } catch (error) {
      error.message += `; последнее состояние: ${JSON.stringify(lastReopened)}`;
      throw error;
    }
    if (
      reopened.activeId !== firstId ||
      !reopened.activeUrl.includes('/first') ||
      !reopened.bounds ||
      reopened.bounds.width <= 0 ||
      reopened.bounds.height <= 0
    ) {
      throw new Error(`Активная вкладка восстановлена неверно: ${JSON.stringify(reopened)}`);
    }
    if (reopened.otherViews.some(Boolean) || !reopened.otherFrozen.every(Boolean)) {
      throw new Error(`Неактивные вкладки не остались спящими: ${JSON.stringify(reopened)}`);
    }

    console.log('FREEZE TEST PASSED');
    await app.evaluate((_electron) =>
      globalThis.__cerberusTest.requestQuit({ skipDownloads: true }),
    );
    await delay(1500);
    await app.close().catch(() => {});
    app = null;
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
    server.close();
  }
}

main().catch((error) => {
  console.error('FREEZE TEST FAILED', error);
  process.exitCode = 1;
});
