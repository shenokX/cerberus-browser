'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-overlays');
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

function overlayState(app, profileId) {
  return controllerCall(
    app,
    profileId,
    `const tab = controller.activeTab();
     return {
       overlayOpen: controller.overlayOpen,
       viewVisible: Boolean(tab && tab.view && tab.view.getVisible()),
     };`,
  );
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      '<!doctype html><html><head><title>Слои интерфейса</title></head><body style="background:#fffbe8;font-family:Segoe UI"><h1 style="padding:40px">Страница под меню</h1><p style="padding:0 40px">Проверка слоёв интерфейса.</p></body></html>',
    );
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
        name: 'Слои',
        color: 'green',
        icon: 'work',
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
        controllerCall(
          app,
          profile.id,
          `const tab = controller.activeTab();
           return Boolean(tab && tab.url === ${JSON.stringify(testUrl)} && !tab.loading);`,
        ),
      20000,
      'загрузка страницы',
    );
    await delay(400);

    const base = await overlayState(app, profile.id);
    if (!base.viewVisible || base.overlayOpen) {
      throw new Error(`Исходное состояние: ${JSON.stringify(base)}`);
    }

    await browser.click('#menuBtn');
    await browser.waitForSelector('#menuPopup:not(.hidden)');
    await delay(500);
    const menu = await overlayState(app, profile.id);
    if (menu.viewVisible || !menu.overlayOpen) {
      throw new Error(`Меню не подняло слой: ${JSON.stringify(menu)}`);
    }
    const snapshot = await browser.evaluate(() => {
      const node = document.getElementById('surfaceSnapshot');
      return {
        hidden: node.classList.contains('hidden'),
        image: node.style.backgroundImage.slice(0, 24),
      };
    });
    if (snapshot.hidden || !snapshot.image.startsWith('url("data:image')) {
      throw new Error(`Снимок страницы: ${JSON.stringify(snapshot)}`);
    }
    const menuBox = await browser.locator('#menuPopup').boundingBox();
    if (!menuBox || menuBox.width < 200 || menuBox.height < 200) {
      throw new Error(`Размер меню: ${JSON.stringify(menuBox)}`);
    }
    await browser.keyboard.press('Escape');
    await delay(500);
    const afterMenu = await overlayState(app, profile.id);
    if (!afterMenu.viewVisible || afterMenu.overlayOpen) {
      throw new Error(`Меню не вернуло страницу: ${JSON.stringify(afterMenu)}`);
    }

    await browser.click('#menuBtn');
    await browser.waitForSelector('#menuPopup:not(.hidden)');
    await browser.click('.menu-item:has-text("Выйти из Cerberus")');
    await browser.waitForSelector('.modal-backdrop .modal');
    await delay(600);
    const modal = await overlayState(app, profile.id);
    if (modal.viewVisible || !modal.overlayOpen) {
      throw new Error(`Модальное окно не подняло слой: ${JSON.stringify(modal)}`);
    }
    const modalBox = await browser.locator('.modal-backdrop .modal').boundingBox();
    if (!modalBox || modalBox.width < 300) {
      throw new Error(`Размер модального окна: ${JSON.stringify(modalBox)}`);
    }
    const modalFocus = await browser.evaluate(() => ({
      tag: document.activeElement?.tagName,
      className: document.activeElement?.className,
    }));
    if (
      modalFocus.tag !== 'BUTTON' ||
      !String(modalFocus.className).split(' ').includes('btn-secondary')
    ) {
      throw new Error(`Фокус модального окна: ${JSON.stringify(modalFocus)}`);
    }
    await browser.keyboard.press('Escape');
    await delay(500);
    const afterModal = await overlayState(app, profile.id);
    if (!afterModal.viewVisible || afterModal.overlayOpen) {
      throw new Error(`Модальное окно не вернуло страницу: ${JSON.stringify(afterModal)}`);
    }
    const snapshotAfter = await browser.evaluate(() =>
      document.getElementById('surfaceSnapshot').classList.contains('hidden'),
    );
    if (!snapshotAfter) {
      throw new Error('Снимок страницы остался после закрытия');
    }

    await controllerCall(
      app,
      profile.id,
      `controller.notify('Проверка уведомления');
       return true;`,
    );
    const toastPage = await waitFor(
      () => app.windows().find((win) => win.url().includes('toast/index.html')),
      10000,
      'окно уведомления',
    );
    await delay(400);
    const toast = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.getURL().includes('toast/index.html'),
      );
      return win
        ? {
            visible: win.isVisible(),
            focusable: win.isFocusable(),
            parent: Boolean(win.getParentWindow()),
          }
        : null;
    });
    if (!toast || !toast.visible || !toast.parent || toast.focusable) {
      throw new Error(`Окно уведомления: ${JSON.stringify(toast)}`);
    }
    const toastText = await toastPage.evaluate(
      () => document.getElementById('message').textContent,
    );
    if (toastText !== 'Проверка уведомления') {
      throw new Error(`Текст уведомления: ${toastText}`);
    }
    const toastState = await overlayState(app, profile.id);
    if (!toastState.viewVisible || toastState.overlayOpen) {
      throw new Error(`Уведомление скрыло страницу: ${JSON.stringify(toastState)}`);
    }

    await controllerCall(
      app,
      profile.id,
      `controller.notify('Не удалось открыть страницу: проверка', 'error');
       return true;`,
    );
    await delay(500);
    const toastError = await toastPage.evaluate(() =>
      document.getElementById('toast').classList.contains('is-error'),
    );
    if (!toastError) {
      throw new Error('Ошибка не отмечена в уведомлении');
    }

    const activeTitle = () =>
      browser.evaluate(
        () => document.querySelector('.tab.is-active .tab-title')?.textContent,
      );
    await browser.click('#menuBtn');
    await browser.waitForSelector('#menuPopup:not(.hidden)');
    await browser.click('.menu-item:has-text("Сжечь данные")');
    await waitFor(
      async () => (await activeTitle()) === 'Сжигание',
      10000,
      'страница сжигания',
    );
    await browser.click('.burn-controls .btn-danger');
    await browser.waitForSelector('.modal-backdrop .modal');
    await delay(300);
    await browser.keyboard.press('Enter');
    await waitFor(
      async () => (await activeTitle()) === 'Новая вкладка',
      10000,
      'подтверждение сжигания по Enter',
    );
    if ((await browser.locator('.modal-backdrop').count()) > 0) {
      throw new Error('Подтверждение не закрылось по Enter');
    }

    await browser.click('#menuBtn');
    await browser.waitForSelector('#menuPopup:not(.hidden)');
    await browser.click('.menu-item:has-text("Сжечь данные")');
    await waitFor(
      async () => (await activeTitle()) === 'Сжигание',
      10000,
      'повторная страница сжигания',
    );
    await browser.click('.burn-controls .btn-danger');
    await browser.waitForSelector('.modal-backdrop .modal');
    await delay(300);
    await browser.keyboard.press('Escape');
    await waitFor(
      () => browser.evaluate(() => document.querySelectorAll('.modal-backdrop').length === 0),
      5000,
      'отмена сжигания по Escape',
    );
    if ((await activeTitle()) !== 'Сжигание') {
      throw new Error('Escape не отменил сжигание');
    }

    console.log('OVERLAYS TEST PASSED');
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
  console.error('OVERLAYS TEST FAILED', error);
  process.exitCode = 1;
});
