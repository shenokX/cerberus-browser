'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-autofill');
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

async function pageValue(app, profileId, script) {
  return app.evaluate(async (_electron, { id, script }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    const tab = controller.activeTab();
    return tab.view.webContents.executeJavaScript(script, true);
  }, { id: profileId, script });
}

async function runInPage(app, profileId, script) {
  return app.evaluate(async (_electron, { id, script }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    const tab = controller.activeTab();
    return tab.view.webContents.executeJavaScript(script, true);
  }, { id: profileId, script });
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
    const form =
      `<form id="login" onsubmit="event.preventDefault(); document.getElementById('status').textContent = 'submitted';">` +
      `<label>Пользователь <input id="user" name="username" type="text" autocomplete="username"></label>` +
      `<label>Пароль <input id="pass" name="password" type="password" autocomplete="current-password"></label>` +
      `<button type="submit">Войти</button>` +
      `</form><div id="status"></div>`;
    let body = form;
    if (request.url === '/delayed-login') {
      body =
        `<form><input id="new-pass" type="password" autocomplete="new-password"></form>` +
        `<form><input autocomplete="username" value="other@example.com">` +
        `<input type="password" autocomplete="current-password"></form>` +
        `<button id="show-login" onclick="this.replaceWith(document.getElementById('login-template').content.cloneNode(true))">Войти</button>` +
        `<template id="login-template">${form}</template>`;
    }
    if (request.url === '/hidden-login') {
      body =
        `<button id="show-login" onclick="document.getElementById('popup').hidden = false">Войти</button>` +
        `<div id="popup" hidden>${form}</div>`;
    }
    response.end(`<!doctype html><html><head><title>Вход</title></head><body>${body}</body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const testUrl = `http://127.0.0.1:${server.address().port}/login`;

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
        name: 'Автозаполнение',
        color: 'green',
        icon: 'personal',
      });
    });
    await app.evaluate((_electron) => {
      const vault = globalThis.__cerberusTest.passwordVault;
      vault.save({
        site: '127.0.0.1',
        username: 'user@example.com',
        password: 'secret-1',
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

    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'user@example.com|secret-1'),
      15000,
      'автозаполнение',
    );

    await runInPage(
      app,
      profile.id,
      "document.querySelector('button[type=submit]').click(); 'ok'",
    );
    await delay(900);
    if (await browser.locator('.modal').count()) {
      throw new Error('Подсказка появилась для уже сохранённого пароля');
    }

    await runInPage(
      app,
      profile.id,
      `(() => {
        const input = document.getElementById('pass');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'secret-2');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return input.value;
      })()`,
    );
    await runInPage(
      app,
      profile.id,
      "document.querySelector('button[type=submit]').click(); 'ok'",
    );
    await browser.waitForSelector('.modal');
    await waitFor(
      () => browser.evaluate(() => document.activeElement?.classList.contains('modal')),
      5000,
      'фокус в подсказке сохранения пароля',
    );
    await browser.screenshot({ path: path.join(root, '.test-output', 'password-prompt.png') });
    const modalText = await browser.locator('.modal').innerText();
    if (!modalText.includes('Сохранить пароль?')) {
      throw new Error(`Неожиданный текст подсказки: ${modalText}`);
    }
    if (!modalText.includes('127.0.0.1') || !modalText.includes('user@example.com')) {
      throw new Error(`В подсказке нет сайта или логина: ${modalText}`);
    }
    await browser.click('.modal button:has-text("Сохранить")');
    await waitFor(
      () =>
        app.evaluate((_electron) => {
          const vault = globalThis.__cerberusTest.passwordVault;
          const item = vault.findForSite('127.0.0.1', 'user@example.com');
          return item ? vault.reveal(item.id) : null;
        }).then((value) => value === 'secret-2'),
      10000,
      'сохранение нового пароля',
    );

    const setPassword = async (value) => {
      await runInPage(
        app,
        profile.id,
        `(() => {
          const input = document.getElementById('pass');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return input.value;
        })()`,
      );
      await runInPage(
        app,
        profile.id,
        "document.querySelector('button[type=submit]').click(); 'ok'",
      );
    };

    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.setProfileType('burn');
    }, profile.id);
    await delay(400);

    await setPassword('secret-3');
    await browser.waitForSelector('.modal');
    await browser.click('.modal button:has-text("Сохранить")');
    await waitFor(
      () =>
        browser.evaluate(() =>
          document.querySelector('.modal')?.textContent.includes('Сохранить сайт при сжигании?'),
        ),
      10000,
      'предложение сделать сайт огнеупорным',
    );
    await browser.click('.modal button:has-text("Сделать огнеупорным")');
    await waitFor(
      () =>
        app.evaluate((_electron, id) => {
          const profile = globalThis.__cerberusTest.profileStore.get(id);
          return (profile.fireproofSites || []).includes('127.0.0.1');
        }, profile.id),
      10000,
      'сайт стал огнеупорным',
    );
    await waitFor(
      () => browser.evaluate(() => document.querySelectorAll('.modal').length === 0),
      5000,
      'закрытие предложения после добавления',
    );

    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.removeFireproofSite('127.0.0.1');
    }, profile.id);
    await delay(400);

    await setPassword('secret-4');
    await browser.waitForSelector('.modal');
    await browser.click('.modal button:has-text("Сохранить")');
    await waitFor(
      () =>
        browser.evaluate(() =>
          document.querySelector('.modal')?.textContent.includes('Сохранить сайт при сжигании?'),
        ),
      10000,
      'повторное предложение огнеупорного сайта',
    );
    await browser.click('.modal button:has-text("Больше не предлагать")');
    await waitFor(
      () =>
        app.evaluate(
          (_electron, id) =>
            globalThis.__cerberusTest.profileStore.get(id).fireproofPromptDismissed === true,
          profile.id,
        ),
      10000,
      'отказ от предложения',
    );
    await waitFor(
      () => browser.evaluate(() => document.querySelectorAll('.modal').length === 0),
      5000,
      'закрытие предложения после отказа',
    );

    await setPassword('secret-5');
    await browser.waitForSelector('.modal');
    await browser.click('.modal button:has-text("Сохранить")');
    await delay(900);
    if ((await browser.locator('.modal').count()) > 0) {
      throw new Error('Предложение появилось после отказа');
    }

    await waitFor(
      () =>
        browser.evaluate(() => {
          const button = document.getElementById('passwordBtn');
          return Boolean(button) && !button.classList.contains('hidden');
        }),
      10000,
      'значок ключа у сайта с сохранённым паролем',
    );
    await browser.click('#passwordBtn');
    await waitFor(
      async () =>
        (await browser.evaluate(
          () => document.querySelector('.tab.is-active .tab-title')?.textContent,
        )) === 'Пароли',
      10000,
      'страница паролей по значку ключа',
    );
    const keyResult = await browser.evaluate(() => ({
      query: document.querySelector('.page-search input')?.value || '',
      rows: document.querySelectorAll('.password-row').length,
    }));
    if (keyResult.query !== '127.0.0.1' || keyResult.rows < 1) {
      throw new Error(`Ключ открыл пароли без фильтра по сайту: ${JSON.stringify(keyResult)}`);
    }

    for (const route of ['/delayed-login', '/hidden-login']) {
      const loginUrl = new URL(route, testUrl).href;
      await browser.fill('#addressInput', loginUrl);
      await browser.press('#addressInput', 'Enter');
      await waitFor(
        () => pageValue(
          app,
          profile.id,
          `location.href === ${JSON.stringify(loginUrl)} && Boolean(document.getElementById('show-login'))`,
        ),
        10000,
        `страница с кнопкой входа ${route}`,
      );
      await delay(3000);
      const prefilled = await pageValue(
        app,
        profile.id,
        "Array.from(document.querySelectorAll('input[type=password]')).some(input => Boolean(input.value))",
      );
      if (prefilled) {
        throw new Error(`Пароль подставлен до открытия формы входа ${route}`);
      }
      await runInPage(app, profile.id, "document.getElementById('show-login').click()");
      await waitFor(
        () => pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'user@example.com|secret-5'),
        5000,
        `автозаполнение формы, открытой после загрузки страницы ${route}`,
      );
    }

    console.log('AUTOFILL TEST PASSED');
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
  console.error('AUTOFILL TEST FAILED', error);
  process.exitCode = 1;
});
