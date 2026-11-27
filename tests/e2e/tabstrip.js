'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-tabstrip');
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

async function installTabMenuCapture(app) {
  await app.evaluate(({ Menu }) => {
    if (!globalThis.__cerberusTabMenuRestore) {
      globalThis.__cerberusTabMenuRestore = Menu.prototype.popup;
      Menu.prototype.popup = function popupCapture() {
        globalThis.__cerberusTabMenu = this;
      };
    }
  });
}

async function restoreTabMenuCapture(app) {
  await app
    .evaluate(({ Menu }) => {
      if (globalThis.__cerberusTabMenuRestore) {
        Menu.prototype.popup = globalThis.__cerberusTabMenuRestore;
        delete globalThis.__cerberusTabMenuRestore;
      }
      delete globalThis.__cerberusTabMenu;
    })
    .catch(() => {});
}

async function captureTabMenu(app, browser, tabId) {
  await app.evaluate(() => {
    globalThis.__cerberusTabMenu = null;
  });
  await browser.evaluate((id) => {
    const strip = document.getElementById('tabstrip');
    const tab = document.querySelector(`.tab[data-id="${id}"]`);
    if (strip && tab) {
      strip.scrollLeft = Math.max(0, tab.offsetLeft - 24);
    }
  }, tabId);
  await delay(150);
  await browser.click(`.tab[data-id="${tabId}"]`, { button: 'right' });
  return waitFor(
    () =>
      app.evaluate(() => {
        const menu = globalThis.__cerberusTabMenu;
        if (!menu) {
          return null;
        }
        const describeIcon = (icon) => {
          const size = icon.getSize();
          const bitmap = icon.toBitmap({ scaleFactor: 1 });
          const width = Math.round(Math.sqrt(bitmap.length / 4));
          const height = width;
          let strong = 0;
          let left = width;
          let top = height;
          let right = -1;
          let bottom = -1;
          for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
              if (bitmap[(y * width + x) * 4 + 3] > 100) {
                strong += 1;
                left = Math.min(left, x);
                top = Math.min(top, y);
                right = Math.max(right, x);
                bottom = Math.max(bottom, y);
              }
            }
          }
          return {
            empty: icon.isEmpty(),
            size,
            bitmap: { width, height },
            strong,
            bbox: strong ? { left, top, right, bottom } : null,
          };
        };
        const describe = (item) => ({
          label: item.label,
          enabled: item.enabled,
          visible: item.visible,
          type: item.type,
          checked: item.checked,
          icon: item.icon ? describeIcon(item.icon) : null,
          submenu: item.submenu ? item.submenu.items.map(describe) : null,
        });
        return menu.items.map(describe);
      }),
    5000,
    'контекстное меню вкладки',
  );
}

async function clickTabMenuItem(app, label) {
  await app.evaluate((_electron, wanted) => {
    const menu = globalThis.__cerberusTabMenu;
    const item = menu && menu.items.find((entry) => entry.label === wanted);
    if (!item) {
      throw new Error(`Пункт меню не найден: ${wanted}`);
    }
    if (!item.enabled) {
      throw new Error(`Пункт меню недоступен: ${wanted}`);
    }
    item.click();
    globalThis.__cerberusTabMenu = null;
  }, label);
}

async function stripState(browser) {
  return browser.evaluate(() => {
    const strip = document.getElementById('tabstrip');
    const active = document.querySelector('.tab.is-active');
    const button = document.getElementById('newTabBtn');
    if (!active) {
      return null;
    }
    const stripRect = strip.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    return {
      scrollLeft: strip.scrollLeft,
      activeLeft: activeRect.left - stripRect.left,
      activeRight: activeRect.right - stripRect.left,
      stripWidth: stripRect.width,
      buttonWidth: button.offsetWidth,
      tabs: document.querySelectorAll('.tab').length,
    };
  });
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
        name: 'Вкладки',
        color: 'cyan',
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
    await browser.waitForSelector('#addressInput');
    await delay(400);
    await installTabMenuCapture(app);

    const ids = await controllerCall(
      app,
      profile.id,
      `const first = controller.activeTab().id;
       const created = [];
       for (let index = 0; index < 18; index += 1) {
         created.push(controller.addTab({ activate: false }).id);
       }
       return { first, last: created[created.length - 1] };`,
    );
    await waitFor(
      async () => (await stripState(browser))?.tabs >= 19,
      10000,
      'вкладки в полосе',
    );

    await controllerCall(
      app,
      profile.id,
      `controller.activateTab(${JSON.stringify(ids.last)});
       return true;`,
    );
    const last = await waitFor(
      async () => {
        const state = await stripState(browser);
        return state && state.scrollLeft > 0 ? state : null;
      },
      10000,
      'прокрутка к последней вкладке',
    );
    if (last.activeRight > last.stripWidth - last.buttonWidth) {
      throw new Error(`Последняя вкладка под кнопкой: ${JSON.stringify(last)}`);
    }

    await controllerCall(
      app,
      profile.id,
      `controller.activateTab(${JSON.stringify(ids.first)});
       return true;`,
    );
    const first = await waitFor(
      async () => {
        const state = await stripState(browser);
        return state && state.scrollLeft === 0 ? state : null;
      },
      10000,
      'прокрутка к первой вкладке',
    );
    if (first.activeLeft < 0 || first.activeRight > 400) {
      throw new Error(`Первая вкладка не видна: ${JSON.stringify(first)}`);
    }

    await browser.click('#newTabBtn');
    await waitFor(
      async () => (await stripState(browser))?.tabs === 20,
      10000,
      'новая вкладка',
    );
    const created = await waitFor(
      async () => {
        const state = await stripState(browser);
        return state && state.activeRight <= state.stripWidth - state.buttonWidth ? state : null;
      },
      10000,
      'видимость новой вкладки',
    );
    if (created.activeRight > created.stripWidth - created.buttonWidth) {
      throw new Error(`Новая вкладка под кнопкой: ${JSON.stringify(created)}`);
    }
    await waitFor(
      () => browser.evaluate(() => document.activeElement?.id === 'addressInput'),
      5000,
      'фокус в адресной строке новой вкладки',
    );

    const menuSetup = await controllerCall(
      app,
      profile.id,
      `const target = controller.addTab({ activate: false });
       Object.assign(target, { internal: null, url: 'https://inactive.example/page', title: 'Inactive site' });
       const rightSite = controller.addTab({ activate: false });
       Object.assign(rightSite, { internal: null, url: 'https://right.example/page', title: 'Right site' });
       const rightInternal = controller.addTab({ internal: 'history', activate: false });
       const unloaded = controller.addTab({ activate: false });
       Object.assign(unloaded, { internal: null, url: 'https://unloaded.example/page', title: 'Unloaded site' });
       const pinned = controller.addTab({ activate: false });
       Object.assign(pinned, { internal: null, url: 'https://pinned.example/page', title: 'Pinned site', pinned: true });
       controller.sortPinnedTabs();
       controller.createGroup(target.id, 'Рабочая', '#ffd23f');
       controller.bookmarkStore.add('https://right.example/page', 'Right site');
       controller.pushState(true);
       controller.saveWindowState(false);
       return {
         targetId: target.id,
         rightSiteId: rightSite.id,
         rightInternalId: rightInternal.id,
         unloadedId: unloaded.id,
         pinnedId: pinned.id,
         activeTabId: controller.activeTabId,
       };`,
    );
    if (menuSetup.activeTabId === menuSetup.targetId) {
      throw new Error('Вкладка для меню не должна быть активной');
    }
    const prepared = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(menuSetup.targetId)});
       const url = tab.url;
       const title = tab.title;
       const internal = tab.internal;
       tab.url = 'cerberus://newtab/';
       tab.internal = null;
       controller.ensureView(tab);
       tab.url = url;
       tab.title = title;
       tab.internal = internal;
       controller.pushState(true);
       return Boolean(tab.view && !tab.view.webContents.isDestroyed());`,
    );
    if (!prepared) {
      throw new Error('Не удалось подготовить представление вкладки для меню');
    }

    const menu = await captureTabMenu(app, browser, menuSetup.targetId);
    const labels = menu.map((item) => item.label);
    const expectedLabels = [
      'Новая вкладка',
      'Дублировать вкладку',
      'Заморозить вкладку',
      'Закрепить вкладку',
      'Добавить в группу',
      'Добавить в закладки',
      'Сделать сайт огнеупорным',
      'Выключить звук вкладки',
      'Сохранить все сайты окна в закладки',
      'Закрыть вкладку',
      'Закрыть другие вкладки',
      'Закрыть обычные вкладки справа',
      'Восстановить закрытую вкладку',
    ];
    const missing = expectedLabels.filter((label) => !labels.includes(label));
    if (missing.length) {
      throw new Error(`В меню нет пунктов: ${missing.join(', ')}`);
    }
    const iconLabels = [
      'Новая вкладка',
      'Дублировать вкладку',
      'Заморозить вкладку',
      'Закрепить вкладку',
      'Выключить звук вкладки',
      'Добавить в группу',
      'Добавить в закладки',
      'Сделать сайт огнеупорным',
      'Сохранить все сайты окна в закладки',
      'Закрыть вкладку',
      'Закрыть другие вкладки',
      'Закрыть обычные вкладки справа',
      'Восстановить закрытую вкладку',
    ];
    for (const label of iconLabels) {
      const item = menu.find((entry) => entry.label === label);
      if (!item?.icon || item.icon.empty) {
        throw new Error(`Пункт меню без иконки: ${label}`);
      }
      if (item.icon.size.width < 8 || item.icon.size.height < 8) {
        throw new Error(`Слишком маленькая иконка меню: ${label} ${JSON.stringify(item.icon.size)}`);
      }
      if (item.icon.strong < 16) {
        throw new Error(
          `Иконка меню почти пустая: ${label} ${JSON.stringify({
            bitmap: item.icon.bitmap,
            strong: item.icon.strong,
          })}`,
        );
      }
      const { width, height } = item.icon.bitmap;
      const { left, top, right, bottom } = item.icon.bbox;
      if (
        !(left < width / 2 && right >= width / 2 && top < height / 2 && bottom >= height / 2) ||
        left === 0 ||
        top === 0 ||
        right === width - 1 ||
        bottom === height - 1
      ) {
        throw new Error(
          `Иконка меню обрезана или смещена: ${label} ${JSON.stringify({
            bitmap: item.icon.bitmap,
            bbox: item.icon.bbox,
          })}`,
        );
      }
    }
    const separators = menu.filter((item) => item.type === 'separator');
    if (separators.some((item) => item.icon)) {
      throw new Error('У разделителя меню не должно быть иконки');
    }

    const muteIndex = labels.indexOf('Выключить звук вкладки');
    const pinIndex = labels.indexOf('Закрепить вкладку');
    const groupIndex = labels.indexOf('Добавить в группу');
    if (muteIndex !== pinIndex + 1) {
      throw new Error(`Звук должен идти сразу после закрепления: ${labels.join(' | ')}`);
    }
    if (menu[muteIndex + 1]?.type !== 'separator') {
      throw new Error(`Звук должен завершать группу закрепления и заморозки: ${labels.join(' | ')}`);
    }
    if (groupIndex !== muteIndex + 2) {
      throw new Error(`Группа должна начинаться после отдельного разделителя: ${labels.join(' | ')}`);
    }

    const groupItem = menu.find((item) => item.label === 'Добавить в группу');
    if (!groupItem?.submenu?.some((item) => item.label === 'Создать группу')) {
      throw new Error('В меню нет действий группы');
    }
    for (const label of ['Создать группу', 'Убрать из группы']) {
      const item = groupItem.submenu.find((entry) => entry.label === label);
      if (!item?.icon || item.icon.empty) {
        throw new Error(`Действие группы без иконки: ${label}`);
      }
    }
    const radioItems = groupItem.submenu.filter((item) => item.type === 'radio');
    if (!radioItems.length || radioItems.some((item) => item.icon)) {
      throw new Error('У radio-пунктов группы должна остаться нативная отметка без иконки');
    }
    if (!radioItems.some((item) => item.label === 'Рабочая' && item.checked)) {
      throw new Error('Выбранная группа не отмечена нативной radio-галочкой');
    }

    await clickTabMenuItem(app, 'Добавить в закладки');
    const bookmarkState = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(menuSetup.targetId)});
       return {
         target: controller.bookmarkStore.isBookmarked(tab.url),
         active: controller.bookmarkStore.isBookmarked(controller.activeTab().url),
       };`,
    );
    if (!bookmarkState.target || bookmarkState.active) {
      throw new Error(`Закладка добавлена не той вкладке: ${JSON.stringify(bookmarkState)}`);
    }
    const menuAfterBookmark = await captureTabMenu(app, browser, menuSetup.targetId);
    if (!menuAfterBookmark.some((item) => item.label === 'Удалить из закладок')) {
      throw new Error('После добавления в закладки нет пункта удаления');
    }
    await clickTabMenuItem(app, 'Удалить из закладок');
    const bookmarkRemoved = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(menuSetup.targetId)});
       return !controller.bookmarkStore.isBookmarked(tab.url);`,
    );
    if (!bookmarkRemoved) {
      throw new Error('Закладка вкладки не удалена');
    }

    await captureTabMenu(app, browser, menuSetup.targetId);
    await clickTabMenuItem(app, 'Сделать сайт огнеупорным');
    const fireproofState = await controllerCall(
      app,
      profile.id,
      `const sites = controller.profile.fireproofSites || [];
       return {
         target: sites.includes('inactive.example'),
         sites: [...sites],
       };`,
    );
    if (!fireproofState.target || fireproofState.sites.length !== 1) {
      throw new Error(`Огнеупорность добавлена не той вкладке: ${JSON.stringify(fireproofState)}`);
    }
    const menuAfterFireproof = await captureTabMenu(app, browser, menuSetup.targetId);
    if (!menuAfterFireproof.some((item) => item.label === 'Убрать из огнеупорных')) {
      throw new Error('После добавления огнеупорности нет пункта удаления');
    }
    await clickTabMenuItem(app, 'Убрать из огнеупорных');
    const fireproofRemoved = await controllerCall(
      app,
      profile.id,
      `return !(controller.profile.fireproofSites || []).includes('inactive.example');`,
    );
    if (!fireproofRemoved) {
      throw new Error('Огнеупорность сайта не удалена');
    }

    await captureTabMenu(app, browser, menuSetup.targetId);
    await clickTabMenuItem(app, 'Выключить звук вкладки');
    const muted = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(menuSetup.targetId)});
       return {
         state: Boolean(tab.muted),
         audio: tab.view.webContents.isAudioMuted(),
       };`,
    );
    if (!muted.state || !muted.audio) {
      throw new Error(`Звук вкладки не выключен: ${JSON.stringify(muted)}`);
    }
    const menuAfterMute = await captureTabMenu(app, browser, menuSetup.targetId);
    if (!menuAfterMute.some((item) => item.label === 'Включить звук вкладки')) {
      throw new Error('После выключения звука нет пункта включения');
    }
    await clickTabMenuItem(app, 'Включить звук вкладки');
    const unmuted = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(menuSetup.targetId)});
       return {
         state: Boolean(tab.muted),
         audio: tab.view.webContents.isAudioMuted(),
       };`,
    );
    if (unmuted.state || unmuted.audio) {
      throw new Error(`Звук вкладки не включён: ${JSON.stringify(unmuted)}`);
    }

    const unloadedMenu = await captureTabMenu(app, browser, menuSetup.unloadedId);
    const unloadedMute = unloadedMenu.find((item) => item.label === 'Выключить звук вкладки');
    if (!unloadedMute?.enabled) {
      throw new Error('Для незагруженной фоновой вкладки нет доступного выключения звука');
    }
    await clickTabMenuItem(app, 'Выключить звук вкладки');
    const unloadedMuted = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(menuSetup.unloadedId)});
       return {
         state: Boolean(tab.muted),
         hasView: Boolean(tab.view),
       };`,
    );
    if (!unloadedMuted.state || unloadedMuted.hasView) {
      throw new Error(`Звук незагруженной вкладки не сохранён: ${JSON.stringify(unloadedMuted)}`);
    }
    const unloadedApplied = await controllerCall(
      app,
      profile.id,
      `const tab = controller.tabs.get(${JSON.stringify(menuSetup.unloadedId)});
       controller.ensureView(tab);
       return Boolean(
         tab.view &&
         !tab.view.webContents.isDestroyed() &&
         tab.view.webContents.isAudioMuted()
       );`,
    );
    if (!unloadedApplied) {
      throw new Error('Сохранённое выключение звука не применено при создании представления');
    }

    await captureTabMenu(app, browser, menuSetup.targetId);
    await clickTabMenuItem(app, 'Сохранить все сайты окна в закладки');
    const savedSites = await controllerCall(
      app,
      profile.id,
      `const items = controller.bookmarkStore.list();
       const count = (url) => items.filter((item) => item.url === url).length;
       return {
         target: count('https://inactive.example/page'),
         right: count('https://right.example/page'),
         pinned: count('https://pinned.example/page'),
         internal: items.some((item) => item.url === 'cerberus://history'),
       };`,
    );
    if (
      savedSites.target !== 1 ||
      savedSites.right !== 1 ||
      savedSites.pinned !== 1 ||
      savedSites.internal
    ) {
      throw new Error(`Сайты окна сохранены неверно: ${JSON.stringify(savedSites)}`);
    }

    await captureTabMenu(app, browser, menuSetup.targetId);
    await clickTabMenuItem(app, 'Закрыть обычные вкладки справа');
    const closedRight = await controllerCall(
      app,
      profile.id,
      `return {
         target: controller.tabs.has(${JSON.stringify(menuSetup.targetId)}),
         rightSite: controller.tabs.has(${JSON.stringify(menuSetup.rightSiteId)}),
         rightInternal: controller.tabs.has(${JSON.stringify(menuSetup.rightInternalId)}),
         pinned: controller.tabs.has(${JSON.stringify(menuSetup.pinnedId)}),
         active: controller.tabs.has(${JSON.stringify(menuSetup.activeTabId)}),
       };`,
    );
    if (
      !closedRight.target ||
      closedRight.rightSite ||
      closedRight.rightInternal ||
      !closedRight.pinned ||
      !closedRight.active
    ) {
      throw new Error(`Вкладки справа закрыты неверно: ${JSON.stringify(closedRight)}`);
    }

    await restoreTabMenuCapture(app);
    console.log('TABSTRIP TEST PASSED');
    await app.evaluate((_electron) =>
      globalThis.__cerberusTest.requestQuit({ skipDownloads: true }),
    );
    await delay(2000);
    await app.close().catch(() => {});
    app = null;
  } finally {
    if (app) {
      await restoreTabMenuCapture(app);
      await app.close().catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error('TABSTRIP TEST FAILED', error);
  process.exitCode = 1;
});
