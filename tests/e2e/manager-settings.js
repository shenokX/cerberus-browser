'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-manager-settings');
const executablePath = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const extensionFixture = path.join(root, 'tests', 'fixtures', 'extension-v1');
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

async function createProfile(manager, name) {
  const before = await manager.locator('.profile-card').count();
  await manager.click('#newProfileBtn');
  await manager.waitForSelector('.modal input.text-input');
  await manager.fill('.modal input.text-input', name);
  await manager.click('.modal button[type="submit"]');
  await waitFor(
    () => manager.locator('.profile-card').count().then((count) => count === before + 1),
    10000,
    `профиль ${name}`,
  );
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  let app = null;
  try {
    app = await electron.launch({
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
    const manager = await waitFor(
      () => app.windows().find((win) => win.url().includes('manager/index.html')),
      20000,
      'окно менеджера',
    );
    await manager.waitForSelector('#newProfileBtn');

    await manager.click('.nav-item[data-view="settings"]');
    await manager.waitForSelector('#settingsTabs');
    assert.ok(
      (await manager.locator('#settingsTabs button').count()) >= 5,
      'в настройках есть разделы',
    );

    await manager.click('#settingsTabs button[data-settings-tab="general"]');
    await manager.waitForSelector('#startupToggle', { state: 'attached' });
    assert.doesNotMatch(
      await manager.locator('[data-settings-pane="general"]').innerText(),
      /Автозапуск.*отключ/i,
      'старое утверждение об отключённом автозапуске убрано',
    );

    await app.evaluate(() => {
      globalThis.__cerberusTest.startupService.setExternalStateForTest(false);
    });
    await manager.evaluate(() => window.dispatchEvent(new Event('focus')));
    await waitFor(
      () => manager.locator('#startupToggle').isChecked().then((checked) => checked === false),
      10000,
      'автозапуск выключен в тестовом сервисе',
    );
    assert.equal(
      await manager.locator('#startupToggle').isDisabled(),
      false,
      'переключатель автозапуска доступен в установленной сборке',
    );
    assert.match(await manager.locator('#startupState').innerText(), /выключен/i);
    let startupState = await app.evaluate(() =>
      globalThis.__cerberusTest.startupService.status(),
    );
    assert.equal(startupState.available, true, 'тестовый сервис доступен без реестра');
    assert.equal(startupState.registered, true, 'системная запись видна даже выключенной');
    assert.equal(startupState.enabled, false, 'свежее состояние выключено');

    await manager.click('#startupToggle + .switch-track');
    await waitFor(
      () => manager.locator('#startupToggle').isChecked().then((checked) => checked === true),
      10000,
      'автозапуск включён через интерфейс',
    );
    await waitFor(
      () =>
        manager
          .locator('#startupState')
          .innerText()
          .then((text) => /запускается при входе/i.test(text)),
      10000,
      'подпись включённого автозапуска',
    );
    startupState = await app.evaluate(() => globalThis.__cerberusTest.startupService.status());
    assert.equal(startupState.enabled, true, 'включение применено в сервисе');

    await app.evaluate(() => {
      globalThis.__cerberusTest.startupService.setExternalStateForTest(false);
    });
    await manager.evaluate(() => window.dispatchEvent(new Event('focus')));
    await waitFor(
      () => manager.locator('#startupToggle').isChecked().then((checked) => checked === false),
      10000,
      'выключение из Диспетчера задач подхвачено при возвращении фокуса',
    );

    await app.evaluate(() => {
      globalThis.__cerberusTest.startupService.setExternalStateForTest(true);
    });
    await manager.evaluate(() => window.dispatchEvent(new Event('focus')));
    await waitFor(
      () => manager.locator('#startupToggle').isChecked().then((checked) => checked === true),
      10000,
      'включение из Диспетчера задач подхвачено при возвращении фокуса',
    );

    await manager.click('#startupToggle + .switch-track');
    await waitFor(
      () => manager.locator('#startupToggle').isChecked().then((checked) => checked === false),
      10000,
      'автозапуск выключен через интерфейс',
    );
    startupState = await app.evaluate(() => globalThis.__cerberusTest.startupService.status());
    assert.equal(startupState.registered, true, 'выключение не удаляет системную запись');
    assert.equal(startupState.enabled, false, 'выключение сохранено в сервисе');

    await manager.click('#settingsTabs button[data-settings-tab="adblock"]');
    await manager.waitForSelector('#settings-adblock:not(.hidden)');
    assert.ok(
      await manager.locator('#settings-adblock .setting-row .switch-track').isVisible(),
      'раздел блокировки открывается при первом запуске',
    );
    assert.ok(
      (await manager.locator('#settingsTabs button[data-settings-tab="adblock"] [data-icon]').count()) === 1,
      'иконка раздела блокировки использует data-icon',
    );

    await manager.click('#settingsTabs button[data-settings-tab="passwords"]');
    await manager.waitForSelector('#passwordsEmpty:not(.hidden)');
    assert.match(await manager.locator('#passwordsEmpty').innerText(), /парол/i);
    assert.ok(await manager.locator('#addPasswordBtn').isVisible(), 'пароли доступны без профилей');

    await manager.click('#settingsTabs button[data-settings-tab="extensions"]');
    await manager.waitForSelector('#extensionsEmpty:not(.hidden)');
    assert.match(await manager.locator('#extensionsEmpty').innerText(), /профил/i);

    await manager.click('#settingsTabs button[data-settings-tab="browser"]');
    await manager.waitForSelector('#defaultBrowserStatus');
    const browserStatus = await manager.locator('#defaultBrowserStatus').innerText();
    assert.ok(browserStatus.trim().length > 0, 'статус браузера по умолчанию заполнен');
    assert.match(browserStatus, /установ|параметр|систем/i);

    await manager.click('.nav-item[data-view="profiles"]');
    await createProfile(manager, 'Настройки');
    await createProfile(manager, 'Расширения');

    await manager.click('.nav-item[data-view="settings"]');
    await manager.click('#settingsTabs button[data-settings-tab="adblock"]');
    await manager.waitForSelector('#settings-adblock:not(.hidden)');
    await manager.waitForSelector('#adblockProfile option:not([value=""])', { state: 'attached' });
    assert.equal(await manager.locator('#adblockEnabled').isChecked(), true, 'блокировка включена по умолчанию');

    await manager.click('#settings-adblock .setting-row .switch-track');
    await waitFor(
      () => manager.locator('#adblockEnabled').isChecked().then((checked) => checked === false),
      10000,
      'блокировка выключена через интерфейс',
    );
    await waitFor(
      () => manager.locator('#settings-adblock .status-line').innerText().then((text) => /выключена/i.test(text)),
      10000,
      'статус выключенной блокировки',
    );
    let blockerState = await app.evaluate(() => JSON.parse(JSON.stringify(globalThis.__cerberusTest.buildManagerState())));
    assert.equal(blockerState.settings.adblock.enabled, false, 'глобальная настройка блокировки сохранена');

    await manager.click('#settings-adblock .setting-row .switch-track');
    await waitFor(
      () => manager.locator('#adblockEnabled').isChecked().then((checked) => checked === true),
      10000,
      'блокировка включена через интерфейс',
    );

    await manager.fill('#adblockExceptionInput', 'https://www.Example.org/some/path');
    await manager.click('#adblockExceptionAdd');
    await manager.waitForSelector('#adblockExceptionsList .password-row');
    assert.match(
      await manager.locator('#adblockExceptionsList .password-row').innerText(),
      /^example\.org$/m,
      'исключение показано в нормализованном виде',
    );
    assert.doesNotMatch(await manager.locator('#adblockExceptionsList').innerText(), /www\.|some\/path/);
    blockerState = await app.evaluate(() => JSON.parse(JSON.stringify(globalThis.__cerberusTest.buildManagerState())));
    const exceptionProfile = blockerState.profiles.find((profile) => profile.adblockExceptions.length > 0);
    assert.deepEqual(exceptionProfile?.adblockExceptions, ['example.org'], 'нормализованное исключение сохранено');
    await waitFor(
      () => manager.locator('#adblockExceptionsStatus').innerText().then((text) => /сайт добавлен/i.test(text)),
      10000,
      'локальный отклик о добавлении исключения',
    );
    assert.match(
      (await manager.locator('#settings-adblock .status-line').innerText()).trim(),
      /^включена$/i,
      'глобальный статус остаётся состоянием, а не уведомлением',
    );

    await manager.click('#adblockExceptionsList .password-row button');
    await waitFor(
      () => manager.locator('#adblockExceptionsList .password-row').count().then((count) => count === 0),
      10000,
      'исключение удалено через интерфейс',
    );
    blockerState = await app.evaluate(() => JSON.parse(JSON.stringify(globalThis.__cerberusTest.buildManagerState())));
    assert.ok(
      blockerState.profiles.every((profile) => profile.adblockExceptions.length === 0),
      'исключение удалено из профиля',
    );
    await waitFor(
      () => manager.locator('#adblockExceptionsStatus').innerText().then((text) => /исключение удалено/i.test(text)),
      10000,
      'локальный отклик об удалении исключения',
    );
    assert.match(
      (await manager.locator('#settings-adblock .status-line').innerText()).trim(),
      /^включена$/i,
      'глобальный статус не меняется после удаления исключения',
    );

    await manager.click('#settingsTabs button[data-settings-tab="passwords"]');
    await manager.waitForSelector('#addPasswordBtn');
    await manager.click('#addPasswordBtn');
    await manager.waitForSelector('.modal input[name="site"]');
    await manager.fill('.modal input[name="site"]', 'example.com');
    await manager.fill('.modal input[name="username"]', 'manager-user');
    await manager.fill('.modal input[name="password"]', 'super-secret-value');
    await manager.click('.modal button[type="submit"]');
    await waitFor(
      () => manager.locator('.password-row').count().then((count) => count === 1),
      10000,
      'пароль появился в менеджере',
    );
    const passwordRowText = await manager.locator('.password-row').innerText();
    assert.match(passwordRowText, /example\.com/);
    assert.doesNotMatch(passwordRowText, /super-secret-value/);

    const mainState = await app.evaluate(() =>
      JSON.stringify(globalThis.__cerberusTest.buildManagerState()),
    );
    assert.doesNotMatch(mainState, /super-secret-value/);

    await manager.click('.password-row button[data-action="reveal"]');
    await waitFor(
      () => manager.locator('.password-row .password-secret').innerText(),
      10000,
      'пароль раскрыт',
    );
    assert.equal(
      await manager.locator('.password-row .password-secret').innerText(),
      'super-secret-value',
    );
    await manager.click('.password-row button[data-action="hide"]');
    await waitFor(
      () => manager.locator('.password-row .password-secret').count().then((count) => count === 0),
      10000,
      'пароль снова скрыт',
    );

    const targetProfile = await app.evaluate((_electron) => {
      const profile = globalThis.__cerberusTest.profileStore
        .list()
        .find((item) => item.name === 'Расширения');
      return profile ? { id: profile.id } : null;
    });
    assert.ok(targetProfile, 'профиль для расширений найден');
    await app.evaluate(async (_electron, { id, fixture }) => {
      await globalThis.__cerberusTest.extensionManager.installForProfile(id, fixture);
    }, { id: targetProfile.id, fixture: extensionFixture });

    await manager.click('.nav-item[data-view="profiles"]');
    await manager.click('.nav-item[data-view="settings"]');
    await manager.click('#settingsTabs button[data-settings-tab="extensions"]');
    await manager.waitForSelector('#extensionProfileSelect');
    await manager.selectOption('#extensionProfileSelect', targetProfile.id);
    await waitFor(
      () => manager.locator('.extension-row').count().then((count) => count === 1),
      10000,
      'расширение появилось в менеджере',
    );
    assert.match(await manager.locator('.extension-row').innerText(), /Test Extension|Тест/i);

    const fixtureExtension = await app.evaluate((_electron, { profileId }) => {
      const extension = globalThis.__cerberusTest.extensionManager.profileList(profileId)[0];
      return extension
        ? {
            id: extension.id,
            name: extension.name,
            version: extension.version,
            enabled: extension.enabled,
            pinned: extension.pinned,
            canLaunch: extension.action.canLaunch,
          }
        : null;
    }, { profileId: targetProfile.id });
    assert.ok(fixtureExtension, 'установленное расширение доступно менеджеру');
    assert.equal(fixtureExtension.pinned, false, 'расширение ещё не закреплено');

    const extensionCard = manager.locator(
      `#extensionsList .extension-row[data-id="${fixtureExtension.id}"]`,
    );
    assert.equal(await extensionCard.count(), 1, 'карточка расширения найдена по id');
    const summaryText = await manager.locator('#extensionsProfileSummary').innerText();
    assert.doesNotMatch(summaryText, /«Расширения»/, 'название профиля не повторяется вне селектора');
    assert.equal(
      await manager.locator('#extensionProfileSelect').inputValue(),
      targetProfile.id,
      'профиль выбран в селекторе',
    );

    await manager.setViewportSize({ width: 760, height: 900 });
    const narrow = await manager.evaluate(() => {
      const row = document.querySelector('.ext-head-row');
      const heading = document.querySelector('.ext-heading').getBoundingClientRect();
      const select = document
        .querySelector('.ext-head-row .profile-select-field')
        .getBoundingClientRect();
      return {
        direction: getComputedStyle(row).flexDirection,
        headingHeight: heading.height,
        gap: select.top - heading.bottom,
      };
    });
    assert.equal(narrow.direction, 'column', 'на узком экране шапка складывается в колонку');
    assert.ok(
      narrow.headingHeight < 140,
      `подпись раздела не растянута по высоте: ${narrow.headingHeight}px`,
    );
    assert.ok(
      narrow.gap <= 30,
      `между подписью и селектором нет пустоты: ${narrow.gap}px`,
    );

    await manager.setViewportSize({ width: 1120, height: 900 });
    const wide = await manager.evaluate(() => {
      const card = document.querySelector('#extensionsList .extension-row');
      const cardRect = card.getBoundingClientRect();
      const head = card.querySelector('.ext-card-head').getBoundingClientRect();
      const toggle = card.querySelector('.ext-card-switch').getBoundingClientRect();
      const actions = card.querySelector('.extension-actions').getBoundingClientRect();
      const install = document.querySelector('.ext-install-card').getBoundingClientRect();
      const folder = document.querySelector('#installExtensionFolder').getBoundingClientRect();
      const file = document.querySelector('#installExtensionFile').getBoundingClientRect();
      const store = document.querySelector('.ext-store-install').getBoundingClientRect();
      const storeInput = document.querySelector('#extensionStoreInput').getBoundingClientRect();
      return {
        cardWidth: cardRect.width,
        cardRight: cardRect.right,
        headWidth: head.width,
        toggleRight: toggle.right,
        actionsWidth: actions.width,
        actionsRight: actions.right,
        installWidth: install.width,
        folder: { x: folder.x, y: folder.y, width: folder.width },
        file: { x: file.x, y: file.y, width: file.width },
        store: { x: store.x, y: store.y, width: store.width },
        storeInputWidth: storeInput.width,
      };
    });
    assert.ok(
      wide.headWidth >= wide.cardWidth * 0.8,
      `шапка карточки растянута: ${wide.headWidth}/${wide.cardWidth}px`,
    );
    assert.ok(
      wide.cardRight - wide.toggleRight <= 30,
      `переключатель у правого края карточки: ${wide.cardRight - wide.toggleRight}px`,
    );
    assert.ok(
      wide.actionsWidth >= wide.cardWidth * 0.8,
      `линия действий растянута: ${wide.actionsWidth}/${wide.cardWidth}px`,
    );
    assert.ok(
      wide.cardRight - wide.actionsRight <= 30,
      `действия доходят до правого края карточки: ${wide.cardRight - wide.actionsRight}px`,
    );
    assert.ok(
      Math.abs(wide.folder.width - wide.file.width) <= 1,
      `локальные установки равны: ${wide.folder.width}/${wide.file.width}px`,
    );
    assert.ok(
      Math.abs(wide.folder.y - wide.file.y) <= 1,
      'локальные установки стоят в одной строке',
    );
    assert.ok(Math.abs(wide.store.x - wide.folder.x) <= 1, 'Store занимает отдельную строку');
    assert.ok(wide.store.y > wide.folder.y, 'Store расположен ниже локальных установок');
    assert.ok(
      wide.store.width >= wide.installWidth * 0.8,
      `строка Store использует ширину карточки: ${wide.store.width}/${wide.installWidth}px`,
    );
    assert.ok(
      wide.storeInputWidth >= 240,
      `поле Store достаточно широкое: ${wide.storeInputWidth}px`,
    );

    assert.match(await extensionCard.innerText(), /Включено/, 'карточка показывает состояние');
    for (const action of ['launch', 'pin', 'apply', 'remove']) {
      assert.equal(
        await extensionCard.locator(`[data-action="${action}"]`).count(),
        1,
        `карточка содержит действие ${action}`,
      );
    }
    assert.equal(
      await extensionCard.locator('[data-action="update-store"]').count(),
      0,
      'обновление не предлагается вне общего набора',
    );

    await extensionCard.locator('[data-action="pin"]').click();
    await waitFor(
      () =>
        extensionCard
          .locator('[data-action="pin"]')
          .innerText()
          .then((text) => /Открепить/i.test(text)),
      10000,
      'кнопка закрепления обновилась',
    );
    const pinnedIds = await app.evaluate((_electron, { profileId }) => {
      return globalThis.__cerberusTest.profileStore.get(profileId).pinnedExtensions;
    }, { profileId: targetProfile.id });
    assert.deepEqual(pinnedIds, [fixtureExtension.id], 'закрепление сохранено в профиле');

    await extensionCard.locator('[data-action="launch"]').click();
    const extensionPopup = await waitFor(
      () =>
        app
          .windows()
          .find(
            (win) =>
              win.url().startsWith('chrome-extension://') && win.url().includes('/popup.html'),
          ),
      20000,
      'popup расширения открыт из менеджера',
    );
    assert.match(extensionPopup.url(), /^chrome-extension:\/\//, 'открыт доверенный адрес расширения');
    await app.evaluate((_electron, { extensionId }) => {
      for (const win of _electron.BrowserWindow.getAllWindows()) {
        const url = win.webContents.getURL();
        if (url.startsWith('chrome-extension://') && url.includes('/popup.html') && url.includes(extensionId)) {
          win.destroy();
        }
      }
    }, { extensionId: fixtureExtension.id });

    await extensionCard.locator('.switch').click();
    await waitFor(
      () =>
        extensionCard
          .innerText()
          .then((text) => /Отключено/i.test(text)),
      10000,
      'расширение отключено',
    );
    assert.match(await extensionCard.innerText(), /Отключено/i);

    await extensionCard.locator('.switch').click();
    await waitFor(
      () =>
        extensionCard
          .innerText()
          .then((text) => /Включено/i.test(text)),
      10000,
      'расширение снова включено',
    );

    await extensionCard.locator('[data-action="apply"]').click();
    await waitFor(
      () => manager.locator('#sharedExtensionsList .extension-row').count().then((count) => count === 1),
      15000,
      'расширение добавлено в общий набор',
    );
    const sharedCard = manager.locator('#sharedExtensionsList .extension-row');
    const sharedText = await sharedCard.innerText();
    assert.match(sharedText, /Настройки/, 'в общем наборе показано состояние профиля Настройки');
    assert.match(sharedText, /Расширения/, 'в общем наборе показано состояние профиля Расширения');
    assert.equal(
      await sharedCard.locator('.ext-state').count(),
      0,
      'в общем наборе нет общей плашки состояния',
    );
    await waitFor(
      () => extensionCard.locator('[data-action="update-store"]').count().then((count) => count === 1),
      10000,
      'для расширения из общего набора доступно обновление',
    );
    assert.equal(
      await extensionCard.locator('[data-action="update-file"]').count(),
      1,
      'для расширения из общего набора доступно обновление из файла',
    );

    await sharedCard.locator('[data-action="remove-shared"]').click();
    await manager.waitForSelector('.modal [data-action="confirm-shared-remove"]');
    assert.match(await manager.locator('.modal').innerText(), /общ/i);
    await manager.click('.modal [data-action="confirm-shared-remove"]');
    await waitFor(
      () => manager.locator('#sharedExtensionsList .extension-row').count().then((count) => count === 0),
      10000,
      'расширение убрано из общего набора',
    );
    assert.ok(
      await manager.locator('#sharedExtensionsEmpty:not(.hidden)').isVisible(),
      'пустой общий набор показан',
    );
    const sharedAfterRemove = await app.evaluate(() =>
      globalThis.__cerberusTest.extensionManager.sharedList(),
    );
    assert.equal(sharedAfterRemove.length, 0, 'общий набор очищен в состоянии');
    assert.equal(
      await manager.locator(`.extension-row[data-id="${fixtureExtension.id}"]`).count(),
      1,
      'удаление из общего набора не удаляет расширение из профиля',
    );
    await waitFor(
      () =>
        extensionCard
          .locator('[data-action="update-store"]')
          .count()
          .then((count) => count === 0),
      10000,
      'обновление из общего набора скрыто после удаления',
    );

    const accepted = await app.evaluate(() =>
      globalThis.__cerberusTest.handleExternalLink('https://example.com/pending-link'),
    );
    assert.equal(accepted, true, 'внешняя ссылка принята');
    await manager.click('.nav-item[data-view="profiles"]');
    await manager.waitForSelector('#pendingLinkBanner:not(.hidden)');
    assert.match(await manager.locator('#pendingLinkText').innerText(), /pending-link/);

    await manager.locator('.profile-card').filter({ hasText: 'Расширения' }).click();
    await waitFor(
      () =>
        app.evaluate((_electron) => {
          const test = globalThis.__cerberusTest;
          const urls = test
            .getControllers()
            .flatMap((controller) => [...controller.tabs.values()].map((tab) => tab.url));
          return urls.some((url) => String(url).includes('pending-link'));
        }),
      20000,
      'ссылка открыта в выбранном профиле',
    );
    const pending = await app.evaluate(() => globalThis.__cerberusTest.getPendingLink());
    assert.equal(pending, null, 'ожидающая ссылка использована');

    console.log('MANAGER SETTINGS TEST PASSED');
    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(2000);
    await app.close().catch(() => {});
    app = null;
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error('MANAGER SETTINGS TEST FAILED', error);
  process.exitCode = 1;
});
