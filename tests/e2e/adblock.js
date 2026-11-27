'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { _electron: electron } = require('playwright-core');

const adblock = require('../../src/main/adblock');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-adblock');
const outputDir = path.join(root, '.test-output');
const enginePath = path.join(outputDir, 'adblock-fixture-engine.bin');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const FIXTURE_FILTERS = ['/ad/banner.js$script', '127.0.0.1##.ad-banner'].join('\n');

function buildFixtureEngine() {
  fs.mkdirSync(outputDir, { recursive: true });
  const engine = adblock.createEngineFromFilters(FIXTURE_FILTERS);
  fs.writeFileSync(enginePath, engine.serialize());
}

function createFixtureServer() {
  let adRequests = 0;
  const server = http.createServer((request, response) => {
    if (request.url === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.url === '/app.js') {
      response.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      response.end('window.appLoaded = true;');
      return;
    }
    if (request.url === '/ad/banner.js') {
      adRequests += 1;
      response.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      response.end('window.adLoaded = true;');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><head><title>Ad fixture</title>
      <style>.ad-banner { width: 100px; height: 20px; background: red; }</style>
      </head><body>
      <div class="ad-banner">ad</div>
      <script src="/app.js"></script>
      <script src="/ad/banner.js"></script>
      </body></html>`,
    );
  });
  return {
    server,
    get adRequests() {
      return adRequests;
    },
  };
}

async function pageSnapshot(app) {
  return app.evaluate(async () => {
    const controller = globalThis.__cerberusTest.getControllers()[0];
    const tab = [...controller.tabs.values()].find((item) => item.view);
    if (!tab) {
      return null;
    }
    return tab.view.webContents.executeJavaScript(`(() => {
      const banner = document.querySelector('.ad-banner');
      return {
        appLoaded: window.appLoaded === true,
        adLoaded: window.adLoaded === true,
        bannerDisplay: banner ? getComputedStyle(banner).display : null,
        exceptions: ${JSON.stringify([...controller.profile.adblockExceptions])},
        enabled: ${controller.appStore.settings.adblockEnabled !== false},
      };
    })()`);
  });
}

async function allPageSnapshots(app) {
  return app.evaluate(async () => {
    const snapshots = [];
    for (const controller of globalThis.__cerberusTest.getControllers()) {
      const exceptions = [...controller.profile.adblockExceptions];
      const enabled = controller.appStore.settings.adblockEnabled !== false;
      for (const tab of controller.tabs.values()) {
        if (!tab.view || tab.view.webContents.isDestroyed()) {
          continue;
        }
        const url = tab.view.webContents.getURL();
        if (!/^https?:/i.test(url)) {
          continue;
        }
        const page = await tab.view.webContents.executeJavaScript(`(() => {
          const banner = document.querySelector('.ad-banner');
          return {
            url: location.href,
            appLoaded: window.appLoaded === true,
            adLoaded: window.adLoaded === true,
            bannerDisplay: banner ? getComputedStyle(banner).display : null,
            marker: window.__cerberusAdblockMarker || null,
          };
        })()`);
        snapshots.push({
          windowId: controller.windowId,
          profileId: controller.profile.id,
          enabled,
          exceptions,
          ...page,
        });
      }
    }
    return snapshots;
  });
}

async function adblockButtonState(browser) {
  return browser.evaluate(() => {
    const button = document.querySelector('#adblockBtn');
    const label = button ? button.querySelector('.adblock-state-label') : null;
    if (!button) {
      return {
        text: null,
        ariaLabel: null,
        title: null,
        width: 0,
        visible: false,
      };
    }
    const rect = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    const icon = button.querySelector('[data-icon] svg');
    const iconRect = icon ? icon.getBoundingClientRect() : null;
    const labelRect = label ? label.getBoundingClientRect() : null;
    return {
      text: (label ? label.textContent : button.innerText).trim(),
      ariaLabel: button.getAttribute('aria-label'),
      title: button.title,
      width: rect.width,
      height: rect.height,
      icon: iconRect
        ? {
            top: iconRect.top,
            bottom: iconRect.bottom,
            left: iconRect.left,
            width: iconRect.width,
            height: iconRect.height,
            centerX: iconRect.left + iconRect.width / 2,
          }
        : null,
      labelRect: labelRect
        ? {
            top: labelRect.top,
            bottom: labelRect.bottom,
            left: labelRect.left,
            width: labelRect.width,
            height: labelRect.height,
            centerX: labelRect.left + labelRect.width / 2,
            fontSize: parseFloat(getComputedStyle(label).fontSize),
          }
        : null,
      visible:
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden',
    };
  });
}

async function markPages(app) {
  await app.evaluate(async () => {
    for (const controller of globalThis.__cerberusTest.getControllers()) {
      for (const tab of controller.tabs.values()) {
        if (!tab.view || tab.view.webContents.isDestroyed()) {
          continue;
        }
        const url = tab.view.webContents.getURL();
        if (!/^https?:/i.test(url)) {
          continue;
        }
        await tab.view.webContents.executeJavaScript(
          "window.__cerberusAdblockMarker = 'kept'",
        );
      }
    }
  });
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
  buildFixtureEngine();

  const fixture = createFixtureServer();
  await new Promise((resolve) => fixture.server.listen(0, '127.0.0.1', resolve));
  const port = fixture.server.address().port;
  const testUrl = `http://127.0.0.1:${port}/page`;

  let app = null;
  const logs = [];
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
        CERBERUS_ADBLOCK_ENGINE: enginePath,
      },
      timeout: 40000,
    });
    app.process().stdout.on('data', (chunk) => logs.push(`[main] ${chunk.toString()}`));
    app.process().stderr.on('data', (chunk) => logs.push(`[main] ${chunk.toString()}`));

    await delay(2500);
    const manager = app.windows().find((win) => win.url().includes('manager/index.html'));
    if (!manager) {
      throw new Error('Manager window not found');
    }
    await manager.waitForSelector('#newProfileBtn');
    await manager.click('#newProfileBtn');
    await manager.waitForSelector('.modal input.text-input');
    await manager.fill('.modal input.text-input', 'Реклама');
    await manager.click('.modal button[type="submit"]');
    await manager.waitForSelector('.profile-card');
    await manager.click('.profile-card .btn-primary');

    let browser = null;
    const started = Date.now();
    while (Date.now() - started < 20000) {
      browser = app.windows().find((win) => win.url().includes('chrome/index.html'));
      if (browser) {
        break;
      }
      await delay(250);
    }
    if (!browser) {
      throw new Error('Browser window not found');
    }
    await browser.waitForSelector('#addressInput');
    await delay(600);

    const engine = await app.evaluate(() => {
      const service = globalThis.__cerberusTest.adblockService;
      return service ? service.status() : null;
    });
    assert.ok(engine && engine.available, 'движок блокировки должен загрузиться');
    assert.equal(engine.networkRules, 1);

    await browser.fill('#addressInput', testUrl);
    await browser.press('#addressInput', 'Enter');
    await delay(2500);

    let snapshot = await pageSnapshot(app);
    assert.ok(snapshot, 'страница должна открыться');
    assert.equal(snapshot.appLoaded, true, 'обычный скрипт должен загрузиться');
    assert.equal(snapshot.adLoaded, false, 'рекламный скрипт должен быть заблокирован');
    assert.equal(snapshot.bannerDisplay, 'none', 'косметическое правило должно скрыть баннер');
    assert.equal(snapshot.enabled, true, 'блокировка включена по умолчанию');

    const activeButton = await adblockButtonState(browser);
    assert.equal(activeButton.visible, true, 'кнопка блокировки должна оставаться доступной');
    assert.equal(activeButton.text, 'Вкл', 'кнопка панели должна показывать включённое состояние');
    assert.match(activeButton.ariaLabel, /^Вкл(?=:|$)/, 'доступное имя должно начинаться с состояния');
    assert.match(
      activeButton.ariaLabel,
      /Отключить блокировку/,
      'доступное имя должно подсказывать действие для включённого состояния',
    );
    assert.doesNotMatch(activeButton.text, /\d/, 'на кнопке панели не должно быть счётчиков');
    assert.ok(
      activeButton.width > 0 && activeButton.width <= 35,
      `кнопка панели должна быть компактной до 35px, сейчас ${activeButton.width}px`,
    );
    assert.ok(
      activeButton.height > 0 && activeButton.height <= 35,
      `кнопка панели должна быть штатной высоты до 35px, сейчас ${activeButton.height}px`,
    );
    assert.ok(activeButton.icon, 'у кнопки панели должен быть SVG-щит');
    assert.ok(activeButton.labelRect, 'у кнопки панели должна быть подпись');
    assert.ok(
      activeButton.icon.width > 0 && activeButton.icon.height > 0,
      'SVG-щит должен иметь измеряемый размер',
    );
    assert.ok(
      activeButton.labelRect.width > 0 && activeButton.labelRect.height > 0,
      'подпись должна иметь измеряемый размер',
    );
    assert.ok(
      activeButton.labelRect.fontSize <= 11,
      `подпись должна оставаться компактной, сейчас ${activeButton.labelRect.fontSize}px`,
    );
    assert.ok(
      activeButton.icon.top < activeButton.labelRect.top,
      'щит должен располагаться над подписью',
    );
    const overlap = activeButton.icon.bottom - activeButton.labelRect.top;
    assert.ok(
      overlap >= 1 && overlap <= 4,
      `подпись должна перекрывать низ щита на 1-4px, сейчас ${overlap}px`,
    );
    assert.ok(
      Math.abs(activeButton.icon.centerX - activeButton.labelRect.centerX) <= 1.5,
      'щит и подпись должны быть выровнены по центру',
    );

    const beforeToggle = fixture.adRequests;
    await app.evaluate(async () => {
      const controller = globalThis.__cerberusTest.getControllers()[0];
      await controller.setAdblockException('127.0.0.1', true);
    });
    await delay(2500);
    snapshot = await pageSnapshot(app);
    assert.deepEqual(snapshot.exceptions, ['127.0.0.1']);
    assert.equal(snapshot.adLoaded, true, 'исключение сайта должно пропускать рекламу');
    assert.ok(fixture.adRequests > beforeToggle);

    const exceptedButton = await adblockButtonState(browser);
    assert.equal(exceptedButton.text, 'Выкл', 'исключение сайта должно показывать выключенное состояние');
    assert.match(exceptedButton.ariaLabel, /^Выкл(?=:|$)/, 'доступное имя должно начинать с состояния исключения');
    assert.match(
      exceptedButton.ariaLabel,
      /исключен|отключена на 127\.0\.0\.1/,
      'доступное имя должно объяснять исключение текущего сайта',
    );
    assert.match(
      exceptedButton.ariaLabel,
      /Включить блокировку/,
      'доступное имя должно подсказывать действие для исключения',
    );
    assert.equal(
      exceptedButton.width,
      activeButton.width,
      'ширина кнопки не должна меняться между включённым и выключенным состояниями',
    );

    await app.evaluate(async () => {
      const controller = globalThis.__cerberusTest.getControllers()[0];
      await controller.setAdblockException('127.0.0.1', false);
    });
    await delay(2500);
    snapshot = await pageSnapshot(app);
    assert.deepEqual(snapshot.exceptions, []);
    assert.equal(snapshot.adLoaded, false, 'после снятия исключения реклама снова блокируется');
    assert.equal(
      (await adblockButtonState(browser)).text,
      'Вкл',
      'после снятия исключения кнопка должна показывать включённое состояние',
    );

    await app.evaluate(async () => {
      const controller = globalThis.__cerberusTest.getControllers()[0];
      controller.setAdblockEnabled(false);
      controller.reload();
    });
    await delay(2500);
    snapshot = await pageSnapshot(app);
    assert.equal(snapshot.enabled, false);
    assert.equal(snapshot.adLoaded, true, 'общий выключатель должен отключать блокировку');

    const globallyOffButton = await adblockButtonState(browser);
    assert.equal(globallyOffButton.text, 'Выкл', 'общий выключатель должен показывать «Выкл»');
    assert.match(globallyOffButton.ariaLabel, /^Выкл(?=:|$)/, 'доступное имя должно начинать с общего «Выкл»');
    assert.match(
      globallyOffButton.ariaLabel,
      /выключена/,
      'доступное имя должно объяснять общее отключение блокировки',
    );
    assert.equal(
      globallyOffButton.width,
      activeButton.width,
      'ширина кнопки не должна меняться при общем выключении',
    );

    await app.evaluate(async () => {
      const controller = globalThis.__cerberusTest.getControllers()[0];
      controller.setAdblockEnabled(true);
      controller.reload();
    });
    await delay(2500);
    snapshot = await pageSnapshot(app);
    assert.equal(snapshot.adLoaded, false);
    assert.equal((await adblockButtonState(browser)).text, 'Вкл');

    await browser.click('#adblockBtn');
    await delay(2500);
    snapshot = await pageSnapshot(app);
    assert.deepEqual(snapshot.exceptions, ['127.0.0.1'], 'кнопка на панели должна отключать защиту сайта');
    assert.equal(snapshot.adLoaded, true);
    const toggledOffButton = await adblockButtonState(browser);
    assert.equal(toggledOffButton.text, 'Выкл', 'клик по кнопке должен перевести подпись в «Выкл»');
    assert.match(toggledOffButton.ariaLabel, /^Выкл(?=:|$)/);
    assert.match(toggledOffButton.ariaLabel, /Включить блокировку/);
    assert.equal(
      toggledOffButton.width,
      activeButton.width,
      'реальный клик не должен менять общую ширину кнопки',
    );

    await browser.click('#adblockBtn');
    await delay(2500);
    snapshot = await pageSnapshot(app);
    assert.deepEqual(snapshot.exceptions, [], 'повторное нажатие должно включать защиту сайта');
    assert.equal(snapshot.adLoaded, false);
    const toggledOnButton = await adblockButtonState(browser);
    assert.equal(toggledOnButton.text, 'Вкл', 'повторный клик должен вернуть подпись «Вкл»');
    assert.match(toggledOnButton.ariaLabel, /^Вкл(?=:|$)/);
    assert.match(toggledOnButton.ariaLabel, /Отключить блокировку/);

    await app.evaluate(() => {
      const controller = globalThis.__cerberusTest.getControllers()[0];
      controller.__adblockServiceBackup = controller.adblockService;
      controller.adblockService = {
        status: () => ({
          available: false,
          engine: 'Ghostery Adblocker',
          error: 'тестовое отключение движка',
        }),
      };
      controller.pushState();
    });
    await delay(800);
    const unavailableButton = await adblockButtonState(browser);
    assert.equal(unavailableButton.text, 'Выкл', 'недоступный движок не должен обещать активную защиту');
    assert.match(unavailableButton.ariaLabel, /^Выкл(?=:|$)/);
    assert.match(
      unavailableButton.ariaLabel,
      /недоступна/,
      'доступное имя должно объяснять недоступность блокировки',
    );
    assert.doesNotMatch(
      unavailableButton.ariaLabel,
      /^Вкл(?=:|$)/,
      'недоступность не должна выдаваться за включённую защиту',
    );
    await app.evaluate(() => {
      const controller = globalThis.__cerberusTest.getControllers()[0];
      controller.adblockService = controller.__adblockServiceBackup;
      delete controller.__adblockServiceBackup;
      controller.pushState();
    });
    await delay(800);
    assert.equal((await adblockButtonState(browser)).text, 'Вкл');

    await browser.click('#extensionsBtn');
    await browser.waitForSelector('#extensionsMenu .extension-menu-manage');
    await browser.click('#extensionsMenu .extension-menu-manage');
    await browser.waitForSelector('.adblock-controls');
    const pageText = await browser.locator('#page').innerText();
    assert.match(pageText, /Блокировка рекламы/);
    assert.doesNotMatch(pageText, /На этой странице заблокировано/);
    assert.doesNotMatch(pageText, /косметических правил/);
    const adblockButton = await adblockButtonState(browser);
    assert.equal(adblockButton.text, 'Вкл', 'без исключения кнопка панели показывает «Вкл»');
    assert.doesNotMatch(adblockButton.text, /\d/, 'на кнопке панели не должно быть счётчиков');
    const siteButtons = browser.locator('.adblock-controls button', { hasText: 'Отключить на сайте' });
    assert.equal(await siteButtons.count(), 1, 'в настройках должен быть переключатель для текущего сайта');
    await siteButtons.first().click();
    await delay(1200);
    snapshot = await pageSnapshot(app);
    assert.deepEqual(snapshot.exceptions, ['127.0.0.1']);
    assert.equal(
      (await adblockButtonState(browser)).text,
      'Выкл',
      'исключение из настроек должно обновить подпись кнопки на «Выкл»',
    );

    // Синхронизация между окнами одного профиля: исключение сайта и общий
    // выключатель должны обновлять состояние всех окон и менеджера без
    // перезагрузки чужих вкладок, а CSS - сниматься и возвращаться.
    const browserWindowsBefore = app
      .windows()
      .filter((win) => win.url().includes('chrome/index.html'));
    await app.evaluate(async () => {
      const controllers = globalThis.__cerberusTest.getControllers();
      await globalThis.__cerberusTest.openProfile(controllers[0].profile.id, {
        newWindow: true,
      });
    });
    let secondBrowser = null;
    const secondStarted = Date.now();
    while (Date.now() - secondStarted < 20000) {
      const browsers = app.windows().filter((win) => win.url().includes('chrome/index.html'));
      if (browsers.length > browserWindowsBefore.length) {
        secondBrowser = browsers[browsers.length - 1];
        break;
      }
      await delay(250);
    }
    if (!secondBrowser) {
      throw new Error('Second browser window not found');
    }
    await secondBrowser.waitForSelector('#addressInput');
    await delay(600);
    await secondBrowser.fill('#addressInput', testUrl);
    await secondBrowser.press('#addressInput', 'Enter');
    await delay(2500);

    const windowIds = await app.evaluate(() =>
      globalThis.__cerberusTest.getControllers().map((controller) => controller.windowId),
    );
    assert.equal(windowIds.length, 2, 'открыто второе окно профиля');
    await delay(500);

    const profileId = await app.evaluate(
      () => globalThis.__cerberusTest.getControllers()[0].profile.id,
    );
    let multi = await allPageSnapshots(app);
    assert.equal(multi.length, 2, 'в обоих окнах открыта тестовая страница');
    assert.ok(
      multi.every((item) => item.exceptions.includes('127.0.0.1')),
      'оба окна видят исключение профиля',
    );

    await app.evaluate(() => {
      const controller = globalThis.__cerberusTest.getControllers()[0];
      const tab = [...controller.tabs.values()].find((item) => /^https?:/i.test(item.url));
      if (tab) {
        controller.activateTab(tab.id);
      }
    });
    await delay(500);
    await markPages(app);
    await app.evaluate(async () => {
      await globalThis.__cerberusTest.getControllers()[0].setAdblockException(
        '127.0.0.1',
        false,
      );
    });
    await delay(2500);
    multi = await allPageSnapshots(app);
    assert.ok(
      multi.every((item) => item.exceptions.length === 0),
      'снятие исключения обновляет профиль во всех окнах',
    );
    assert.ok(
      multi.every((item) => item.bannerDisplay === 'none'),
      'косметика возвращается во всех окнах',
    );
    assert.equal(
      multi.find((item) => item.windowId === windowIds[1]).marker,
      'kept',
      'чужое окно не перезагружается при изменении исключения',
    );
    assert.equal(
      multi.find((item) => item.windowId === windowIds[0]).marker,
      null,
      'текущая вкладка по-прежнему перезагружается штатно',
    );
    let managerState = await app.evaluate(() => globalThis.__cerberusTest.buildManagerState());
    assert.deepEqual(
      managerState.profiles.find((profile) => profile.id === profileId).adblockExceptions,
      [],
      'менеджер видит снятое исключение',
    );

    await markPages(app);
    await app.evaluate(() => {
      globalThis.__cerberusTest.getControllers()[0].setAdblockEnabled(false);
    });
    await delay(1800);
    multi = await allPageSnapshots(app);
    assert.ok(multi.every((item) => item.enabled === false), 'выключатель применён во всех окнах');
    assert.ok(multi.every((item) => item.marker === 'kept'), 'глобальный выключатель не перезагружает вкладки');
    assert.ok(
      multi.every((item) => item.bannerDisplay !== 'none'),
      'отключение снимает косметические стили',
    );
    managerState = await app.evaluate(() => globalThis.__cerberusTest.buildManagerState());
    assert.equal(managerState.settings.adblock.enabled, false, 'менеджер видит выключенную блокировку');

    await app.evaluate(() => {
      globalThis.__cerberusTest.getControllers()[0].setAdblockEnabled(true);
    });
    await delay(1800);
    multi = await allPageSnapshots(app);
    assert.ok(multi.every((item) => item.enabled === true), 'выключатель снова применён во всех окнах');
    assert.ok(multi.every((item) => item.marker === 'kept'), 'включение не перезагружает вкладки');
    assert.ok(
      multi.every((item) => item.bannerDisplay === 'none'),
      'включение заново применяет косметические стили',
    );
    managerState = await app.evaluate(() => globalThis.__cerberusTest.buildManagerState());
    assert.equal(managerState.settings.adblock.enabled, true, 'менеджер видит включённую блокировку');

    const managerCheck = await (async () => {
      const managerWindow = app
        .windows()
        .find((win) => win.url().includes('manager/index.html'));
      if (!managerWindow) {
        return null;
      }
      return managerWindow.evaluate(async () => {
        const before = await window.cerberusManager.getState();
        const profileId = before.profiles[0].id;
        let invalidRejected = false;
        try {
          await window.cerberusManager.setAdblockSettings({
            enabled: false,
            profileId,
            exceptions: ['javascript:alert(1)'],
          });
        } catch {
          invalidRejected = true;
        }
        const afterInvalid = await window.cerberusManager.getState();
        await window.cerberusManager.setAdblockSettings({ enabled: false });
        const disabled = await window.cerberusManager.getState();
        await window.cerberusManager.setAdblockSettings({
          enabled: true,
          profileId,
          exceptions: ['example.com'],
        });
        const restored = await window.cerberusManager.getState();
        return {
          before: before.settings.adblock.enabled,
          disabled: disabled.settings.adblock.enabled,
          restored: restored.settings.adblock.enabled,
          exceptions: restored.profiles[0].adblockExceptions,
          invalidRejected,
          invalidEnabled: afterInvalid.settings.adblock.enabled,
          invalidExceptions: afterInvalid.profiles[0].adblockExceptions,
          beforeExceptions: before.profiles[0].adblockExceptions,
        };
      });
    })();
    assert.ok(managerCheck, 'окно менеджера должно быть доступно');
    assert.equal(managerCheck.before, true);
    assert.equal(managerCheck.invalidRejected, true, 'некорректный патч отклонён');
    assert.equal(managerCheck.invalidEnabled, true, 'некорректный патч не сохраняет enabled');
    assert.deepEqual(
      managerCheck.invalidExceptions,
      managerCheck.beforeExceptions,
      'некорректный патч не сохраняет исключения',
    );
    assert.equal(managerCheck.disabled, false);
    assert.equal(managerCheck.restored, true);
    assert.deepEqual(managerCheck.exceptions, ['example.com']);

    await delay(1200);
    multi = await allPageSnapshots(app);
    assert.ok(
      multi.every(
        (item) =>
          item.enabled === true &&
          item.exceptions.length === 1 &&
          item.exceptions[0] === 'example.com' &&
          item.bannerDisplay === 'none',
      ),
      'патч менеджера обновляет профиль и косметику во всех окнах',
    );

    console.log('Adblock e2e: OK');
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
    fixture.server.close();
    console.log(logs.join(''));
  }
}

main().catch((error) => {
  console.error('ADBLOCK FAILED', error);
  process.exitCode = 1;
});
