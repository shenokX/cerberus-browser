'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-newtab-shortcuts');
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
        name: 'Быстрый доступ',
        color: 'violet',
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
    await browser.waitForSelector('#newtabInput');

    const longTitle =
      'Очень длинное название закладки для проверки компактной сетки быстрого доступа без переполнения';
    await controllerCall(
      app,
      profile.id,
      `controller.bookmarkStore.add('https://example.com/one', 'Первый сайт');
       controller.bookmarkStore.add('https://example.com/two', ${JSON.stringify(longTitle)});
       controller.pushState(true);
       return true;`,
    );
    await delay(300);

    const empty = await browser.locator('.shortcuts-empty').count();
    if (empty !== 1) {
      throw new Error('Пустой быстрый доступ не показан');
    }
    const addLabel = await browser.getAttribute('#shortcutAddBtn', 'aria-label');
    if (!addLabel || !addLabel.includes('заклад')) {
      throw new Error(`Доступное имя кнопки добавления: ${addLabel}`);
    }

    await browser.click('#shortcutAddBtn');
    await browser.waitForSelector('.shortcut-choice');
    const choices = await browser.locator('.shortcut-choice').count();
    if (choices !== 2) {
      throw new Error(`Закладок в выборе: ${choices}`);
    }
    await browser.locator('.shortcut-choice:has-text("Первый сайт")').click();
    await browser.waitForSelector('.shortcut-item');
    await browser.waitForFunction(
      () => document.querySelector('.shortcut-title')?.textContent === 'Первый сайт',
    );
    await browser.locator('.modal .btn-primary:has-text("Готово")').click();
    await browser.waitForFunction(() => !document.querySelector('.modal'));

    let shortcuts = await controllerCall(
      app,
      profile.id,
      'return controller.bookmarkStore.listShortcuts();',
    );
    if (shortcuts.length !== 1) {
      throw new Error(`Быстрых ссылок после добавления: ${shortcuts.length}`);
    }
    if (!shortcuts[0].bookmarkId) {
      throw new Error('Быстрая ссылка не связана с закладкой');
    }
    const bookmarksAfterAdd = await controllerCall(
      app,
      profile.id,
      'return controller.bookmarkStore.list().length;',
    );
    if (bookmarksAfterAdd !== 2) {
      throw new Error(`Закладок после добавления ссылки: ${bookmarksAfterAdd}`);
    }

    await browser.click('#shortcutEditBtn');
    await browser.waitForSelector('.shortcut-item.is-editing');
    const pressed = await browser.getAttribute('#shortcutEditBtn', 'aria-pressed');
    if (pressed !== 'true') {
      throw new Error(`Состояние режима изменения: ${pressed}`);
    }
    await browser.click('.shortcut-link');
    await browser.waitForSelector('.modal .text-input');
    await browser.fill('.modal .text-input', 'Короткое имя');
    await browser.click('.modal .btn-primary:has-text("Сохранить")');
    await browser.waitForFunction(
      () => document.querySelector('.shortcut-title')?.textContent === 'Короткое имя',
    );

    await browser.click('.shortcut-remove');
    await browser.waitForFunction(() => !document.querySelector('.shortcut-item'));
    const afterShortcutRemove = await controllerCall(
      app,
      profile.id,
      `return {
         shortcuts: controller.bookmarkStore.listShortcuts().length,
         bookmarks: controller.bookmarkStore.list().length,
       };`,
    );
    if (afterShortcutRemove.shortcuts !== 0 || afterShortcutRemove.bookmarks !== 2) {
      throw new Error(
        `Удаление ссылки затронуло закладки: ${JSON.stringify(afterShortcutRemove)}`,
      );
    }

    await controllerCall(
      app,
      profile.id,
      `for (let index = 0; index < 18; index += 1) {
         const title = index === 0
           ? 'Очень длинное название закладки для проверки переноса и устойчивой компактной раскладки без переполнения'
           : 'Сайт ' + (index + 1);
         const bookmark = controller.bookmarkStore.add('https://example.com/page-' + index, title);
         controller.bookmarkStore.addShortcut(bookmark.id);
       }
       controller.pushState(true);
       return true;`,
    );
    await waitFor(
      () => browser.locator('.shortcut-item').count().then((count) => count === 18),
      10000,
      'восемнадцать быстрых ссылок',
    );

    const layout = await browser.evaluate(() => {
      const grid = document.getElementById('shortcutsGrid');
      const title = document.querySelector('.shortcut-title');
      const style = title ? getComputedStyle(title) : null;
      return {
        items: document.querySelectorAll('.shortcut-item').length,
        gridOverflow: grid.scrollWidth > grid.clientWidth + 1,
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        titleOverflow: style ? style.textOverflow : '',
        titleWrap: style ? style.whiteSpace : '',
        labelled: Array.from(document.querySelectorAll('.shortcut-link')).every(
          (item) => Boolean(item.getAttribute('aria-label')),
        ),
      };
    });
    if (
      layout.items !== 18 ||
      layout.gridOverflow ||
      layout.pageOverflow ||
      layout.titleOverflow !== 'ellipsis' ||
      layout.titleWrap !== 'nowrap' ||
      !layout.labelled
    ) {
      throw new Error(`Раскладка быстрых ссылок: ${JSON.stringify(layout)}`);
    }

    shortcuts = await controllerCall(
      app,
      profile.id,
      'return controller.bookmarkStore.listShortcuts();',
    );
    const removed = await controllerCall(
      app,
      profile.id,
      `controller.deleteShortcutBookmark(${JSON.stringify(shortcuts[0].id)});
       return {
         shortcuts: controller.bookmarkStore.listShortcuts().length,
         bookmarks: controller.bookmarkStore.list().length,
       };`,
    );
    if (removed.shortcuts !== 17 || removed.bookmarks !== 19) {
      throw new Error(`Явное удаление закладки: ${JSON.stringify(removed)}`);
    }

    await controllerCall(
      app,
      profile.id,
      `controller.toggleBookmarksBar();
       return true;`,
    );
    await browser.waitForSelector('#bookmarksBar:not(.hidden)');
    const bar = await browser.evaluate(() => ({
      chips: document.querySelectorAll('.bookmark-chip').length,
      icons: document.querySelectorAll('.bookmark-chip .shortcut-favicon').length,
    }));
    if (bar.chips === 0 || bar.chips !== bar.icons) {
      throw new Error(`Компактная панель закладок: ${JSON.stringify(bar)}`);
    }
    await controllerCall(
      app,
      profile.id,
      `controller.toggleBookmarksBar();
       return true;`,
    );

    console.log('NEWTAB SHORTCUTS TEST PASSED');
    await app.evaluate((_electron) =>
      globalThis.__cerberusTest.requestQuit({ skipDownloads: true }),
    );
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
  console.error('NEWTAB SHORTCUTS TEST FAILED', error);
  process.exitCode = 1;
});
