'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { _electron: electron } = require('playwright-core');
const { normalizeSite } = require('../../src/main/passwords');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-autofill');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function checkSiteNormalization() {
  const alpha = normalizeSite('https://alpha.example.com/login');
  const beta = normalizeSite('https://beta.example.com/login');
  const rootSite = normalizeSite('https://www.example.com/');
  if (alpha !== 'alpha.example.com' || beta !== 'beta.example.com' || alpha === beta) {
    throw new Error(`Соседние поддомены не различаются: ${alpha} / ${beta}`);
  }
  if (rootSite !== 'example.com') {
    throw new Error(`Корневой хост с www нормализуется неверно: ${rootSite}`);
  }
}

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
  return pageValue(app, profileId, script);
}

async function clickInPage(app, profileId, selector) {
  const point = await app.evaluate(async (_electron, { id, selector }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    const tab = controller.activeTab();
    const contents = tab.view.webContents;
    const rect = await contents.executeJavaScript(
      `(() => {
        const node = document.querySelector(${JSON.stringify(selector)});
        if (!node) {
          return null;
        }
        const box = node.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`,
      true,
    );
    if (!rect) {
      throw new Error(`Не найдено поле ${selector}`);
    }
    contents.focus();
    const x = Math.round(rect.x);
    const y = Math.round(rect.y);
    contents.sendInputEvent({ type: 'mouseMove', x, y });
    contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    return rect;
  }, { id: profileId, selector });
  await delay(180);
  return point;
}

async function typeInPage(app, profileId, text) {
  await app.evaluate(async (_electron, { id, text }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    const tab = controller.activeTab();
    tab.view.webContents.insertText(text);
  }, { id: profileId, text });
  await delay(140);
}

async function setPageValues(app, profileId, values) {
  await runInPage(
    app,
    profileId,
    `(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const values = ${JSON.stringify(values)};
      for (const [selector, value] of Object.entries(values)) {
        const input = document.querySelector(selector);
        if (!input) {
          continue;
        }
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    })()`,
  );
  await delay(120);
}

async function navigate(browser, app, profileId, url) {
  await browser.evaluate((target) => window.cerberus.navigate(target), url);
  await waitFor(
    () =>
      app.evaluate((_electron, { id, url }) => {
        const controller = globalThis.__cerberusTest
          .getControllers()
          .find((item) => item.profile.id === id);
        const tab = controller.activeTab();
        return Boolean(tab && tab.url === url && !tab.loading);
      }, { id: profileId, url }),
    20000,
    `загрузка ${url}`,
  );
  await delay(350);
}

async function popupVisible(browser) {
  return browser.locator('#autofillPopup:not(.hidden)').count().then((count) => count > 0);
}

async function accountNames(browser) {
  return browser.locator('.autofill-account-name').allInnerTexts();
}

async function chooseAccount(browser, username) {
  await browser.locator('.autofill-account').filter({ hasText: username }).click();
}

async function main() {
  checkSiteNormalization();
  fs.rmSync(dataDir, { recursive: true, force: true });
  const loginForm =
    `<form id="login" onsubmit="event.preventDefault(); document.getElementById('status').textContent = 'submitted';">` +
    `<label>Пользователь <input id="user" name="username" type="text" autocomplete="username"></label>` +
    `<label>Пароль <input id="pass" name="password" type="password" autocomplete="current-password"></label>` +
    `<button type="submit">Войти</button>` +
    `</form><div id="status"></div>`;
  const server = http.createServer((request, response) => {
    if (request.url === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    let head = '<title>Вход</title>';
    let body = loginForm;
    if (request.url === '/delayed-login') {
      body =
        `<form><input id="new-pass" type="password" autocomplete="new-password"></form>` +
        `<form><input autocomplete="username" value="other@example.com">` +
        `<input type="password" autocomplete="current-password"></form>` +
        `<button id="show-login" onclick="this.replaceWith(document.getElementById('login-template').content.cloneNode(true))">Войти</button>` +
        `<template id="login-template">${loginForm}</template>`;
    }
    if (request.url === '/hidden-login') {
      body =
        `<button id="show-login" onclick="document.getElementById('popup').hidden = false">Войти</button>` +
        `<div id="popup" hidden>${loginForm}</div>`;
    }
    if (request.url === '/guards') {
      body =
        `<form><input id="filled-pass" type="password" autocomplete="current-password" value="already-filled"></form>` +
        `<form><input autocomplete="username">` +
        `<input id="new-pass" type="password" autocomplete="new-password"></form>` +
        `<form><input autocomplete="username">` +
        `<input id="ro-pass" type="password" autocomplete="current-password" readonly></form>` +
        `<div hidden><form><input autocomplete="username">` +
        `<input id="hidden-pass" type="password" autocomplete="current-password"></form></div>`;
    }
    if (request.url === '/actions') {
      body =
        `<form id="same-form" action="/login" onsubmit="event.preventDefault()">` +
        `<input id="same-user" autocomplete="username">` +
        `<input id="same-pass" type="password" autocomplete="current-password"></form>` +
        `<form id="late-form" action="/login" onsubmit="event.preventDefault()">` +
        `<input id="late-user" autocomplete="username">` +
        `<input id="late-pass" type="password" autocomplete="current-password"></form>` +
        `<form id="external-form" action="http://127.0.0.2:${port}/login">` +
        `<input id="external-user" autocomplete="username">` +
        `<input id="external-pass" type="password" autocomplete="current-password"></form>` +
        `<form id="formaction-form" action="/login">` +
        `<input id="formaction-user" autocomplete="username">` +
        `<input id="formaction-pass" type="password" autocomplete="current-password">` +
        `<button id="external-submit" type="submit" formaction="https://example.com/collect">Отправить</button></form>` +
        `<form id="outside-button-form" action="/login">` +
        `<input id="outside-button-user" autocomplete="username">` +
        `<input id="outside-button-pass" type="password" autocomplete="current-password"></form>` +
        `<button id="outside-button-submit" type="submit" form="outside-button-form" formaction="https://example.com/collect">Отправить</button>` +
        `<form id="outside-input-form" action="/login">` +
        `<input id="outside-input-user" autocomplete="username">` +
        `<input id="outside-input-pass" type="password" autocomplete="current-password"></form>` +
        `<input id="outside-image-submit" type="image" form="outside-input-form" formaction="https://example.com/collect" alt="Отправить">`;
    }
    if (request.url === '/actions-base') {
      head = '<title>Вход</title><base href="https://example.com/">';
      body =
        `<form id="base-form" action="login" onsubmit="event.preventDefault()">` +
        `<input id="base-user" autocomplete="username">` +
        `<input id="base-pass" type="password" autocomplete="current-password"></form>`;
    }
    if (request.url === '/plain') {
      body = '<h1>Обычная страница</h1><p>Без формы входа.</p>';
    }
    response.end(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
  const port = server.address().port;
  const loginUrl = `http://127.0.0.1:${port}/login`;
  const otherSourceUrl = `http://127.0.0.2:${port}/login`;
  const alphaUrl = `http://alpha.cerberus.test:${port}/login`;
  const betaUrl = `http://beta.cerberus.test:${port}/login`;

  let app = null;
  try {
    app = await electron.launch({
      executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
      args: [
        '.',
        '--dev',
        '--host-resolver-rules=MAP alpha.cerberus.test 127.0.0.1, MAP beta.cerberus.test 127.0.0.1',
      ],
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
      vault.save({
        site: '127.0.0.1',
        username: 'second@example.com',
        password: 'secret-2',
      });
      vault.save({
        site: 'alpha.cerberus.test',
        username: 'alpha@example.com',
        password: 'alpha-secret',
      });
      vault.save({
        site: 'beta.cerberus.test',
        username: 'beta@example.com',
        password: 'beta-secret',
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
    await navigate(browser, app, profile.id, loginUrl);

    await delay(1500);
    const initial = await pageValue(
      app,
      profile.id,
      "document.getElementById('user').value + '|' + document.getElementById('pass').value",
    );
    if (initial !== '|') {
      throw new Error(`Пароль подставлен без выбора аккаунта: ${initial}`);
    }
    if (await popupVisible(browser)) {
      throw new Error('Окно выбора аккаунта появилось без действия пользователя');
    }

    await clickInPage(app, profile.id, '#pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    await waitFor(
      () => accountNames(browser).then((names) => names.length === 2),
      5000,
      'два сохранённых аккаунта',
    );
    const names = (await accountNames(browser)).slice().sort();
    if (names[0] !== 'second@example.com' || names[1] !== 'user@example.com') {
      throw new Error(`Неверный список аккаунтов: ${JSON.stringify(names)}`);
    }
    if ((await pageValue(app, profile.id, "document.getElementById('pass').value")) !== '') {
      throw new Error('Пароль подставлен до выбора аккаунта');
    }
    await browser.screenshot({ path: path.join(root, '.test-output', 'autofill-choose.png') });

    await chooseAccount(browser, 'user@example.com');
    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'user@example.com|secret-1'),
      5000,
      'заполнение выбранного аккаунта',
    );
    await waitFor(() => popupVisible(browser).then((visible) => !visible), 5000, 'закрытие выбора');
    const submitted = await pageValue(app, profile.id, "document.getElementById('status').textContent");
    if (submitted) {
      throw new Error('Форма отправлена автоматически');
    }

    await clickInPage(app, profile.id, '#pass');
    await delay(900);
    if (await popupVisible(browser)) {
      throw new Error('Окно выбора появилось для заполненного поля пароля');
    }

    await navigate(browser, app, profile.id, loginUrl);
    await clickInPage(app, profile.id, '#pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    await browser.keyboard.press('Escape');
    await waitFor(() => popupVisible(browser).then((visible) => !visible), 5000, 'отмена по Escape');
    await waitFor(
      () => pageValue(app, profile.id, 'document.activeElement ? document.activeElement.id : ""').then((id) => id === 'pass'),
      5000,
      'возврат фокуса в поле пароля',
    );
    const afterCancel = await pageValue(
      app,
      profile.id,
      "document.getElementById('user').value + '|' + document.getElementById('pass').value",
    );
    if (afterCancel !== '|') {
      throw new Error(`Поля изменены после отмены: ${afterCancel}`);
    }

    await browser.waitForSelector('#passwordBtn:not(.hidden)');
    await browser.click('#passwordBtn');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    await waitFor(
      () => accountNames(browser).then((items) => items.length === 2),
      5000,
      'повторное открытие по значку ключа',
    );
    await chooseAccount(browser, 'second@example.com');
    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'second@example.com|secret-2'),
      5000,
      'повторное заполнение по значку ключа',
    );

    await navigate(browser, app, profile.id, loginUrl);
    await clickInPage(app, profile.id, '#user');
    await typeInPage(app, profile.id, 'user@example.com');
    const typedLogin = await pageValue(app, profile.id, "document.getElementById('user').value");
    if (typedLogin !== 'user@example.com') {
      throw new Error(`Не удалось ввести логин: ${typedLogin}`);
    }
    await clickInPage(app, profile.id, '#pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    const filtered = await accountNames(browser);
    if (filtered.length !== 1 || filtered[0] !== 'user@example.com') {
      throw new Error(`Список не ограничен введённым логином: ${JSON.stringify(filtered)}`);
    }
    await chooseAccount(browser, 'user@example.com');
    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'user@example.com|secret-1'),
      5000,
      'заполнение при введённом логине',
    );

    await navigate(browser, app, profile.id, loginUrl);
    await clickInPage(app, profile.id, '#user');
    await typeInPage(app, profile.id, 'other@example.com');
    await clickInPage(app, profile.id, '#pass');
    await delay(900);
    if (await popupVisible(browser)) {
      throw new Error('Окно выбора появилось для неизвестного логина');
    }
    if ((await pageValue(app, profile.id, "document.getElementById('pass').value")) !== '') {
      throw new Error('Пароль подставлен при неизвестном логине');
    }

    await navigate(browser, app, profile.id, `http://127.0.0.1:${port}/delayed-login`);
    await delay(1000);
    if (await popupVisible(browser)) {
      throw new Error('Окно выбора появилось до открытия отложенной формы');
    }
    await clickInPage(app, profile.id, '#show-login');
    await waitFor(
      () => pageValue(app, profile.id, "Boolean(document.getElementById('pass'))"),
      5000,
      'появление отложенной формы',
    );
    await clickInPage(app, profile.id, '#pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    await chooseAccount(browser, 'user@example.com');
    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'user@example.com|secret-1'),
      5000,
      'заполнение отложенной формы',
    );

    await navigate(browser, app, profile.id, `http://127.0.0.1:${port}/hidden-login`);
    await clickInPage(app, profile.id, '#show-login');
    await waitFor(
      () => pageValue(app, profile.id, "Boolean(document.getElementById('pass')) && !document.getElementById('popup').hidden"),
      5000,
      'появление скрытой формы',
    );
    await clickInPage(app, profile.id, '#pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    await chooseAccount(browser, 'second@example.com');
    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'second@example.com|secret-2'),
      5000,
      'заполнение скрытой формы',
    );

    await navigate(browser, app, profile.id, `http://127.0.0.1:${port}/guards`);
    for (const selector of ['#filled-pass', '#new-pass', '#ro-pass']) {
      await clickInPage(app, profile.id, selector);
      await delay(800);
      if (await popupVisible(browser)) {
        throw new Error(`Окно выбора появилось для неподходящего поля ${selector}`);
      }
    }

    await navigate(browser, app, profile.id, `http://127.0.0.1:${port}/actions`);
    for (const selector of [
      '#external-pass',
      '#formaction-pass',
      '#outside-button-pass',
      '#outside-input-pass',
    ]) {
      await clickInPage(app, profile.id, selector);
      await delay(900);
      if (await popupVisible(browser)) {
        throw new Error(`Окно выбора появилось для внешнего action ${selector}`);
      }
      const value = await pageValue(
        app,
        profile.id,
        `document.querySelector(${JSON.stringify(selector)}).value`,
      );
      if (value !== '') {
        throw new Error(`Пароль подставлен для внешнего action ${selector}`);
      }
    }

    await navigate(browser, app, profile.id, `http://127.0.0.1:${port}/actions-base`);
    await clickInPage(app, profile.id, '#base-pass');
    await delay(900);
    if (await popupVisible(browser)) {
      throw new Error('Окно выбора появилось для относительного action с внешним base');
    }
    if ((await pageValue(app, profile.id, "document.getElementById('base-pass').value")) !== '') {
      throw new Error('Пароль подставлен для относительного action с внешним base');
    }

    await navigate(browser, app, profile.id, `http://127.0.0.1:${port}/actions`);
    await clickInPage(app, profile.id, '#same-pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    await chooseAccount(browser, 'user@example.com');
    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('same-user').value + '|' + document.getElementById('same-pass').value",
        ).then((value) => value === 'user@example.com|secret-1'),
      5000,
      'заполнение формы с action текущего origin',
    );

    await clickInPage(app, profile.id, '#late-pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    await runInPage(
      app,
      profile.id,
      `document.getElementById('late-form').action = 'http://127.0.0.2:${port}/login'; true`,
    );
    await chooseAccount(browser, 'user@example.com');
    await delay(700);
    const lateValues = await pageValue(
      app,
      profile.id,
      "document.getElementById('late-user').value + '|' + document.getElementById('late-pass').value",
    );
    if (lateValues !== '|') {
      throw new Error(`Поля заполнены после смены action на внешний: ${lateValues}`);
    }

    await navigate(browser, app, profile.id, alphaUrl);
    await browser.waitForSelector('#passwordBtn:not(.hidden)');
    await browser.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    const keyOpacity = await browser.evaluate(() => {
      const button = document.getElementById('passwordBtn');
      return button ? getComputedStyle(button).opacity : '';
    });
    if (keyOpacity !== '1') {
      throw new Error(`Значок ключа скрыт без наведения: ${keyOpacity}`);
    }
    await clickInPage(app, profile.id, '#pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    let subdomainNames = await accountNames(browser);
    if (subdomainNames.length !== 1 || subdomainNames[0] !== 'alpha@example.com') {
      throw new Error(`На alpha показан чужой аккаунт: ${JSON.stringify(subdomainNames)}`);
    }
    await chooseAccount(browser, 'alpha@example.com');
    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'alpha@example.com|alpha-secret'),
      5000,
      'заполнение на alpha',
    );

    await navigate(browser, app, profile.id, betaUrl);
    await browser.waitForSelector('#passwordBtn:not(.hidden)');
    await clickInPage(app, profile.id, '#pass');
    await browser.waitForSelector('#autofillPopup:not(.hidden)');
    subdomainNames = await accountNames(browser);
    if (subdomainNames.length !== 1 || subdomainNames[0] !== 'beta@example.com') {
      throw new Error(`На beta показан чужой аккаунт: ${JSON.stringify(subdomainNames)}`);
    }
    await chooseAccount(browser, 'beta@example.com');
    await waitFor(
      () =>
        pageValue(
          app,
          profile.id,
          "document.getElementById('user').value + '|' + document.getElementById('pass').value",
        ).then((value) => value === 'beta@example.com|beta-secret'),
      5000,
      'заполнение на beta',
    );

    await navigate(browser, app, profile.id, otherSourceUrl);
    await clickInPage(app, profile.id, '#pass');
    await delay(1000);
    if (await popupVisible(browser)) {
      throw new Error('Окно выбора появилось для другого источника');
    }
    if ((await pageValue(app, profile.id, "document.getElementById('pass').value")) !== '') {
      throw new Error('Пароль подставлен для другого источника');
    }

    await navigate(browser, app, profile.id, loginUrl);
    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.setSharedPasswords(false);
    }, profile.id);
    await delay(500);
    if (await browser.locator('#passwordBtn:not(.hidden)').count()) {
      throw new Error('Значок ключа виден при отключённых общих паролях');
    }
    await clickInPage(app, profile.id, '#pass');
    await delay(1000);
    if (await popupVisible(browser)) {
      throw new Error('Окно выбора появилось при отключённых общих паролях');
    }
    if ((await pageValue(app, profile.id, "document.getElementById('pass').value")) !== '') {
      throw new Error('Пароль подставлен при отключённых общих паролях');
    }

    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.setSharedPasswords(true);
    }, profile.id);
    await navigate(browser, app, profile.id, loginUrl);
    await setPageValues(app, profile.id, {
      '#user': 'user@example.com',
      '#pass': 'secret-3',
    });
    await clickInPage(app, profile.id, '#login button[type=submit]');
    await browser.waitForSelector('.modal');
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
        }).then((value) => value === 'secret-3'),
      10000,
      'сохранение нового пароля',
    );

    await app.evaluate((_electron, id) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.setProfileType('burn');
    }, profile.id);
    await delay(500);

    await navigate(browser, app, profile.id, loginUrl);
    await setPageValues(app, profile.id, {
      '#user': 'user@example.com',
      '#pass': 'secret-4',
    });
    await clickInPage(app, profile.id, '#login button[type=submit]');
    await browser.waitForSelector('.modal');
    await browser.click('.modal button:has-text("Сохранить")');
    await waitFor(
      () =>
        browser.evaluate(() =>
          document
            .querySelector('.modal')
            ?.textContent.includes('Сохранить сайт при сжигании?'),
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

    await navigate(browser, app, profile.id, loginUrl);
    await setPageValues(app, profile.id, {
      '#user': 'user@example.com',
      '#pass': 'secret-5',
    });
    await clickInPage(app, profile.id, '#login button[type=submit]');
    await browser.waitForSelector('.modal');
    await browser.click('.modal button:has-text("Сохранить")');
    await waitFor(
      () =>
        browser.evaluate(() =>
          document
            .querySelector('.modal')
            ?.textContent.includes('Сохранить сайт при сжигании?'),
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

    await navigate(browser, app, profile.id, loginUrl);
    await setPageValues(app, profile.id, {
      '#user': 'user@example.com',
      '#pass': 'secret-6',
    });
    await clickInPage(app, profile.id, '#login button[type=submit]');
    await browser.waitForSelector('.modal');
    await browser.click('.modal button:has-text("Сохранить")');
    await delay(900);
    if ((await browser.locator('.modal').count()) > 0) {
      throw new Error('Предложение появилось после отказа');
    }

    await navigate(browser, app, profile.id, `http://127.0.0.1:${port}/plain`);
    await browser.waitForSelector('#passwordBtn:not(.hidden)');
    await browser.click('#passwordBtn');
    await waitFor(
      async () =>
        (await browser.evaluate(
          () => document.querySelector('.tab.is-active .tab-title')?.textContent,
        )) === 'Пароли',
      10000,
      'страница паролей по значку ключа без формы',
    );
    const keyResult = await browser.evaluate(() => ({
      query: document.querySelector('.page-search input')?.value || '',
      rows: document.querySelectorAll('.password-row').length,
    }));
    if (keyResult.query !== '127.0.0.1' || keyResult.rows < 2) {
      throw new Error(`Ключ открыл пароли без фильтра по сайту: ${JSON.stringify(keyResult)}`);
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
