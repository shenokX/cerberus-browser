'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-themes');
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

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(shotDir, { recursive: true });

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
    await app.evaluate(() => {
      globalThis.__cerberusTest.appStore.update({ theme: 'light' });
    });
    const profile = await app.evaluate(() => {
      return globalThis.__cerberusTest.profileStore.create({
        name: 'Темы',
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

    const background = await browser.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
    );
    if (background !== '#f2f3f4') {
      throw new Error(`Токены не применились: ${background}`);
    }

    await app.evaluate(async (_electron, id) => {
      const controller = globalThis.__cerberusTest.getControllers().find(
        (item) => item.profile.id === id,
      );
      controller.openInternal('settings');
    }, profile.id);
    await waitFor(
      () => browser.locator('.settings-grid .card').count(),
      10000,
      'страница настроек',
    );
    await waitFor(
      () => browser.locator('.theme-block').count(),
      5000,
      'блок своей темы',
    );

    const saved = await browser.evaluate(() =>
      window.cerberus.saveTheme({
        name: 'Тестовая палитра',
        base: 'cerberus',
        dark: false,
        tokens: {
          bg: '#101820',
          text: '#f4f4f4',
          surface: '#1a2430',
          border: '#33465a',
        },
      }),
    );
    await waitFor(
      () =>
        browser.evaluate(
          () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === '#101820',
        ),
      5000,
      'применение своей темы',
    );
    if (!saved.id || !fs.existsSync(path.join(dataDir, 'themes', `${saved.id}.json`))) {
      throw new Error('Файл темы не создан');
    }

    const badTheme = await browser.evaluate(async () => {
      try {
        await window.cerberus.saveTheme({
          name: 'Плохая',
          base: 'cerberus',
          dark: false,
          tokens: { bg: 'red' },
        });
        return null;
      } catch (error) {
        return error.message;
      }
    });
    if (!badTheme || !badTheme.includes('RRGGBB')) {
      throw new Error(`Неверная палитра не отклонена: ${badTheme}`);
    }

    await browser.evaluate(() => window.cerberus.setPalette('cerberus'));
    await waitFor(
      () =>
        browser.evaluate(
          () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === '#f2f3f4',
        ),
      5000,
      'возврат к стандартной палитре',
    );

    await browser.evaluate(() => window.cerberus.setPalette('okean'));
    await waitFor(
      () =>
        browser.evaluate(
          () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === '#f3ead8',
        ),
      5000,
      'применение новой палитры Океан',
    );
    await browser.evaluate(() => window.cerberus.setPalette('arktika'));
    await waitFor(
      () =>
        browser.evaluate(
          () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === '#edf7fb',
        ),
      5000,
      'применение новой палитры Арктика',
    );
    await browser.evaluate(() => window.cerberus.setPalette('cerberus'));
    await waitFor(
      () =>
        browser.evaluate(
          () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === '#f2f3f4',
        ),
      5000,
      'возврат к стандартной палитре после новых',
    );

    await browser.reload();
    await browser.waitForSelector('.theme-block .palette-card');
    await browser.click(`.palette-card[data-palette="${saved.id}"]`);
    await waitFor(
      () =>
        browser.evaluate(
          () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === '#101820',
        ),
      5000,
      'применение своей палитры через карточку',
    );
    await browser.click('.theme-block .btn:has-text("Изменить")');
    await browser.waitForSelector('.modal .theme-grid');
    const beforePreview = await browser.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
    );
    const firstColor = browser.locator('.theme-value').first();
    await firstColor.fill('#f4f4f4');
    await firstColor.press('Tab');
    const textColor = browser.locator('.theme-field:has-text("Основной текст") .theme-value');
    await textColor.fill('#f4f4f4');
    await textColor.press('Tab');
    const afterPreview = await browser.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
    );
    if (beforePreview === afterPreview || afterPreview !== '#f4f4f4') {
      throw new Error(`Живой предпросмотр не работает: ${beforePreview} -> ${afterPreview}`);
    }
    const warningVisible = await browser.evaluate(
      () => !document.querySelector('.theme-warning').classList.contains('hidden'),
    );
    if (!warningVisible) {
      const debug = await browser.evaluate(() => ({
        values: [...document.querySelectorAll('.theme-value')].slice(0, 4).map((node) => node.value),
        warning: document.querySelector('.theme-warning').className,
        warningText: document.querySelector('.theme-warning').textContent,
        theme: document.documentElement.dataset.theme,
      }));
      throw new Error(`Предупреждение о контрасте не показано: ${JSON.stringify(debug)}`);
    }
    await browser.screenshot({ path: path.join(shotDir, 'browser-theme-editor.png') });
    await browser.keyboard.press('Escape');
    await waitFor(
      () =>
        browser.evaluate(
          (expected) =>
            getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() === expected,
          beforePreview,
        ),
      5000,
      'возврат предпросмотра',
    );

    const customPack = await browser.evaluate(() =>
      window.cerberus.saveIconPack({
        name: 'Свой линейный',
        base: 'rounded',
        overrides: {
          search:
            '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10 10l4 4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
        },
      }),
    );
    if (!customPack.id || !fs.existsSync(path.join(dataDir, 'icons', `${customPack.id}.json`))) {
      throw new Error('Файл набора иконок не создан');
    }
    await waitFor(
      () =>
        browser.evaluate(() => {
          const node = document.querySelector('.pack-card.is-active');
          return Boolean(node && node.textContent.includes('Свой линейный'));
        }),
      5000,
      'применение своего набора иконок',
    );
    for (const pack of ['Bootstrap', 'Tabler', 'Phosphor']) {
      await browser.click(`.pack-card:has-text("${pack}")`);
      await waitFor(
        () =>
          browser.evaluate((label) => {
            const node = document.querySelector('.pack-card.is-active');
            return Boolean(node && node.textContent.includes(label));
          }, pack),
        5000,
        `переключение встроенного набора иконок ${pack}`,
      );
    }
    await browser.click('.pack-card:has-text("Bootstrap")');
    await waitFor(
      () =>
        browser.evaluate(() => {
          const node = document.querySelector('.pack-card.is-active');
          return Boolean(node && node.textContent.includes('Bootstrap'));
        }),
      5000,
      'возврат к Bootstrap Icons',
    );

    const manager = app.windows().find((win) => win.url().includes('manager/index.html'));
    if (!manager) {
      throw new Error('Окно менеджера не найдено для проверки оформления');
    }
    await manager.click('.nav-item[data-view="settings"]');
    await manager.click('#settingsTabs button[data-settings-tab="appearance"]');
    await manager.waitForSelector('#appearancePaletteGrid .palette-card');
    const managerState = await manager.evaluate(() => ({
      palettes: document.querySelectorAll('#appearancePaletteGrid .palette-card').length,
      packs: document.querySelectorAll('#appearanceIconPackGrid .pack-card').length,
      oldTheme: Boolean(document.getElementById('themeSegmented')),
      oldAccent: Boolean(document.querySelector('.color-row')),
      activePack: document.querySelector('#appearanceIconPackGrid .pack-card.is-active')?.textContent,
      newPalette: Boolean(document.querySelector('#appearancePaletteGrid [data-palette="okean"]')),
      newPacks: ['tabler', 'phosphor'].every((id) =>
        Boolean(document.querySelector(`#appearanceIconPackGrid [data-pack="${id}"]`)),
      ),
    }));
    if (managerState.palettes < 9 || managerState.packs < 5) {
      throw new Error(`Оформление менеджера не отрисовано: ${JSON.stringify(managerState)}`);
    }
    if (!managerState.newPalette || !managerState.newPacks) {
      throw new Error(`Новые палитры и наборы не отрисованы: ${JSON.stringify(managerState)}`);
    }
    if (managerState.oldTheme || managerState.oldAccent) {
      throw new Error('Старые переключатели темы и акцента остались в менеджере');
    }
    if (!managerState.activePack || !managerState.activePack.includes('Bootstrap')) {
      throw new Error(`Набор иконок не применился в менеджере: ${managerState.activePack}`);
    }

    console.log('THEME TEST PASSED');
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
  }
}

main().catch((error) => {
  console.error('THEME TEST FAILED', error);
  process.exitCode = 1;
});
