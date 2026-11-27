'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-settings');
const executablePath = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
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

async function launch() {
  const app = await electron.launch({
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
  await waitFor(
    () => app.windows().some((win) => win.url().includes('manager/index.html')),
    20000,
    'окно менеджера',
  );
  return app;
}

function readProfile(profileId) {
  return JSON.parse(
    fs.readFileSync(path.join(dataDir, 'profiles', profileId, 'profile.json'), 'utf8'),
  );
}

async function pageState(app, profileId) {
  try {
    return await app.evaluate(async (_electron, { id }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      const tab = controller ? controller.activeTab() : null;
      if (!tab || !tab.view || tab.view.webContents.isDestroyed()) {
        return null;
      }
      return tab.view.webContents.executeJavaScript(`({
        localStorage: localStorage.getItem('cerberus-test'),
        cookie: document.cookie,
        title: document.title,
      })`);
    }, { id: profileId });
  } catch {
    return null;
  }
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      '<!doctype html><html><head><title>Настройки</title></head><body><h1>Настройки профиля</h1></body></html>',
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/settings`;

  let app = null;
  try {
    app = await launch();
    const profile = await app.evaluate((_electron) => {
      return globalThis.__cerberusTest.profileStore.create({
        name: 'Настройки',
        color: 'teal',
        icon: 'settings',
      });
    });
    const profileId = profile.id;
    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.openProfile(id);
    }, { id: profileId });
    await waitFor(
      () => app.windows().some((win) => win.url().includes('chrome/index.html')),
      20000,
      'окно профиля',
    );

    const chromeWindow = app.windows().find((win) => win.url().includes('chrome/index.html'));
    await chromeWindow.waitForFunction(() => Boolean(window.CerberusSelect));
    const selectCleanup = await chromeWindow.evaluate(async () => {
      const host = document.createElement('div');
      host.innerHTML =
        '<select aria-label="Тестовый список"><option>Один</option><option>Два</option></select>';
      document.body.append(host);
      const select = host.querySelector('select');
      window.CerberusSelect.enhance(select);
      select.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      const popoverId = select.getAttribute('aria-controls');
      const popover = document.getElementById(popoverId);
      const opened = Boolean(popover && !popover.hidden);
      const focused = document.activeElement === select;

      const moved = document.createElement('div');
      document.body.append(moved);
      moved.append(host);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const reparented =
        select.isConnected &&
        select.hasAttribute('data-cerberus-select') &&
        Boolean(document.getElementById(popoverId)?.isConnected);

      host.remove();
      moved.remove();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return {
        opened,
        focused,
        reparented,
        popoverRemoved: !document.getElementById(popoverId),
        enhanced: select.hasAttribute('data-cerberus-select'),
      };
    });
    assert.equal(selectCleanup.opened, true);
    assert.equal(selectCleanup.focused, true);
    assert.equal(selectCleanup.reparented, true);
    assert.equal(selectCleanup.popoverRemoved, true);
    assert.equal(selectCleanup.enhanced, false);

    await chromeWindow.evaluate(() => window.openPanel('settings'));
    await chromeWindow.waitForSelector('.settings-grid > .card');
    const wideLayout = await chromeWindow.evaluate(() => {
      const grid = document.querySelector('.settings-grid');
      const cards = [...grid.querySelectorAll(':scope > .card')];
      const titleOf = (card) => card.querySelector('h2')?.textContent.trim() || '';
      const byTitle = (title) => cards.find((card) => titleOf(card) === title);
      const box = (node) => {
        const rect = node.getBoundingClientRect();
        return {
          top: Math.round(rect.top * 10) / 10,
          bottom: Math.round(rect.bottom * 10) / 10,
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
        };
      };
      const contentBottom = (card) => {
        const style = getComputedStyle(card);
        return box(card).bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth);
      };
      const pairs = [
        ['Профиль', 'Тип профиля'],
        ['Браузер', 'Общие пароли'],
        ['Огнеупорные сайты', 'Cookies и данные сайтов'],
        ['Разрешения сайтов', 'Безопасность'],
      ].map(([left, right]) => {
        const first = byTitle(left);
        const second = byTitle(right);
        return {
          left,
          right,
          first: box(first),
          second: box(second),
          footerGaps: [...first.querySelectorAll(':scope > .panel-actions')].map((actions) => {
            return Math.round((contentBottom(first) - box(actions).bottom) * 10) / 10;
          }).concat(
            [...second.querySelectorAll(':scope > .panel-actions')].map((actions) => {
              return Math.round((contentBottom(second) - box(actions).bottom) * 10) / 10;
            }),
          ),
        };
      });
      const wideTitles = ['Оформление', 'Память и вкладки', 'Блокировка рекламы и трекеров', 'Данные'];
      const wide = wideTitles.map((title) => {
        const card = byTitle(title);
        return { title, box: box(card), grid: box(grid) };
      });
      return {
        grid: box(grid),
        count: cards.length,
        pairs,
        wide,
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        browserDividers: (() => {
          const card = byTitle('Браузер');
          const rows = [...card.querySelectorAll('.setting-row')];
          return rows.slice(1).map((row, index) => {
            const previous = rows[index];
            const divider = box(row).top;
            const previousSpan = previous.querySelector('.setting-label span');
            const previousToggle = previous.querySelector('.switch-track');
            const nextStrong = row.querySelector('.setting-label strong');
            return {
              before: divider - box(previousSpan).bottom,
              beforeControl: divider - Math.max(
                box(previousSpan).bottom,
                previousToggle ? box(previousToggle).bottom : 0,
              ),
              after: box(nextStrong).top - divider,
            };
          });
        })(),
      };
    });
    assert.equal(wideLayout.count, 12, 'настройки браузера показывают все карточки');
    assert.equal(wideLayout.columns, 2, 'широкий макет настроек использует две колонки');
    for (const pair of wideLayout.pairs) {
      assert.ok(Math.abs(pair.first.top - pair.second.top) <= 1, `${pair.left} и ${pair.right}: общий верхний край`);
      assert.ok(Math.abs(pair.first.bottom - pair.second.bottom) <= 1, `${pair.left} и ${pair.right}: общий нижний край`);
      assert.ok(Math.abs(pair.first.width - pair.second.width) <= 1, `${pair.left} и ${pair.right}: одинаковая ширина`);
      assert.ok(Math.abs(pair.first.height - pair.second.height) <= 1, `${pair.left} и ${pair.right}: одинаковая высота`);
      for (const gap of pair.footerGaps) {
        assert.ok(gap >= 0 && gap <= 3, `${pair.left}/${pair.right}: футер действия прижат к низу (${gap})`);
      }
    }
    for (const item of wideLayout.wide) {
      assert.ok(Math.abs(item.box.left - item.grid.left) <= 1, `${item.title}: начинается с края сетки`);
      assert.ok(Math.abs(item.box.right - item.grid.right) <= 1, `${item.title}: занимает отдельный широкий ряд`);
    }
    assert.ok(wideLayout.browserDividers.length >= 2, 'в карточке браузера есть разделители');
    for (const divider of wideLayout.browserDividers) {
      assert.ok(divider.before >= 9, `браузер: отступ до разделителя ${divider.before}`);
      assert.ok(divider.beforeControl >= 9, `браузер: отступ от контрола до разделителя ${divider.beforeControl}`);
      assert.ok(divider.after >= 9, `браузер: отступ после разделителя ${divider.after}`);
    }

    await chromeWindow.setViewportSize({ width: 760, height: 900 });
    const narrowLayout = await chromeWindow.evaluate(() => {
      const grid = document.querySelector('.settings-grid');
      const cards = [...grid.querySelectorAll(':scope > .card')].filter(
        (card) => getComputedStyle(card).display !== 'none',
      );
      const rects = cards.map((card) => card.getBoundingClientRect());
      const sorted = [...rects].sort((a, b) => a.top - b.top);
      let maxGap = 0;
      for (let index = 1; index < sorted.length; index += 1) {
        maxGap = Math.max(maxGap, sorted[index].top - sorted[index - 1].bottom);
      }
      const input = document.querySelector('.settings-search input');
      input.value = 'Поисковая система';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const visible = [...grid.querySelectorAll(':scope > .card')].filter(
        (card) => getComputedStyle(card).display !== 'none',
      );
      const filtered = visible.map((card) => ({
        title: card.querySelector('h2')?.textContent.trim(),
        top: card.getBoundingClientRect().top,
      }));
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const restored = [...grid.querySelectorAll(':scope > .card')].filter(
        (card) => getComputedStyle(card).display !== 'none',
      ).length;
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        width: grid.getBoundingClientRect().width,
        overflow: grid.scrollWidth - grid.clientWidth,
        maxLeft: Math.max(...rects.map((rect) => rect.left)),
        minLeft: Math.min(...rects.map((rect) => rect.left)),
        maxRight: Math.max(...rects.map((rect) => rect.right)),
        maxWidth: Math.max(...rects.map((rect) => rect.width)),
        maxGap,
        filtered,
        restored,
      };
    });
    assert.equal(narrowLayout.columns, 1, 'на 760px настройки складываются в одну колонку');
    assert.ok(narrowLayout.overflow <= 1, `нет горизонтальной прокрутки (${narrowLayout.overflow})`);
    assert.ok(narrowLayout.maxRight - narrowLayout.minLeft <= narrowLayout.width + 1, 'карточки не выходят за пределы сетки');
    assert.ok(narrowLayout.maxLeft - narrowLayout.minLeft <= 1, 'в узком режиме карточки выровнены по левому краю');
    assert.ok(narrowLayout.maxWidth <= narrowLayout.width + 1, 'карточки занимают ширину колонки');
    assert.ok(narrowLayout.maxGap <= 20, `нет пустых высоких строк (${narrowLayout.maxGap})`);
    assert.equal(narrowLayout.filtered.length, 1, 'фильтр оставляет одну подходящую карточку');
    assert.equal(narrowLayout.filtered[0].title, 'Браузер', 'фильтр находит карточку браузера');
    assert.equal(narrowLayout.restored, 12, 'после очистки фильтра карточки возвращаются');
    await chromeWindow.setViewportSize({ width: 1280, height: 900 });

    await app.evaluate(async (_electron, { id, url }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.navigateToUrl(url);
    }, { id: profileId, url });
    await waitFor(
      () => pageState(app, profileId).then((state) => state && state.title === 'Настройки'),
      15000,
      'загрузка страницы настроек',
    );

    const filled = await app.evaluate(async (_electron, { id }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      const tab = controller.activeTab();
      return tab.view.webContents.executeJavaScript(`(() => {
        localStorage.setItem('cerberus-test', 'value');
        document.cookie = 'cerberus-test=value; path=/';
        return { localStorage: localStorage.getItem('cerberus-test'), cookie: document.cookie };
      })()`);
    }, { id: profileId });
    assert.equal(filled.localStorage, 'value');
    assert.match(filled.cookie, /cerberus-test=value/);

    const applied = await app.evaluate(async (_electron, { id }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      await controller.setPermission('camera', 'block');
      await controller.setPermission('microphone', 'allow');
      await controller.setBlockThirdPartyCookies(false);
      const state = controller.buildState();
      return {
        permissions: state.permissions,
        blockThirdPartyCookies: state.blockThirdPartyCookies,
      };
    }, { id: profileId });
    assert.equal(applied.permissions.camera, 'block');
    assert.equal(applied.permissions.microphone, 'allow');
    assert.equal(applied.blockThirdPartyCookies, false);

    const saved = readProfile(profileId);
    assert.equal(saved.permissions.camera, 'block');
    assert.equal(saved.permissions.microphone, 'allow');
    assert.equal(saved.blockThirdPartyCookies, false);

    await app.evaluate(async (_electron, { id }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      await controller.clearSiteData('site');
    }, { id: profileId });

    const cleared = await waitFor(
      async () => {
        const state = await pageState(app, profileId);
        return state && state.localStorage === null ? state : null;
      },
      15000,
      'очистка данных сайта',
    );
    assert.equal(cleared.localStorage, null);
    assert.equal(cleared.cookie, '');

    const manager = app.windows().find((win) => win.url().includes('manager/index.html'));
    assert.ok(manager, 'окно менеджера доступно');
    await manager.click('.nav-item[data-view="settings"]');
    await manager.waitForSelector('#settingsTabs');
    await manager.click('#settingsTabs button[data-settings-tab="general"]');
    await manager.waitForSelector('.settings-pane[data-settings-pane="general"]:not(.hidden)');
    const managerGeneral = await manager.evaluate(() => {
      const grid = document.querySelector('.settings-pane[data-settings-pane="general"] .settings-grid');
      const panels = [...grid.querySelectorAll(':scope > .panel')];
      const box = (node) => {
        const rect = node.getBoundingClientRect();
        return {
          top: Math.round(rect.top * 10) / 10,
          bottom: Math.round(rect.bottom * 10) / 10,
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
        };
      };
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        grid: box(grid),
        panels: panels.map((panel) => ({
          title: panel.querySelector('h2')?.textContent.trim(),
          box: box(panel),
        })),
      };
    });
    assert.equal(managerGeneral.columns, 2, 'менеджер: две колонки для коротких настроек');
    assert.ok(
      Math.abs(managerGeneral.panels[0].box.top - managerGeneral.panels[1].box.top) <= 1 &&
        Math.abs(managerGeneral.panels[0].box.bottom - managerGeneral.panels[1].box.bottom) <= 1 &&
        Math.abs(managerGeneral.panels[0].box.width - managerGeneral.panels[1].box.width) <= 1,
      'менеджер: первая пара коротких настроек выровнена по краям и ширине',
    );
    for (const panel of managerGeneral.panels.slice(2)) {
      assert.ok(
        Math.abs(panel.box.left - managerGeneral.grid.left) <= 1 &&
          Math.abs(panel.box.right - managerGeneral.grid.right) <= 1,
        `менеджер: ${panel.title} идёт на всю ширину`,
      );
    }

    await manager.click('#settingsTabs button[data-settings-tab="appearance"]');
    await manager.waitForSelector('.settings-pane[data-settings-pane="appearance"]:not(.hidden)');
    const managerAppearance = await manager.evaluate(() => {
      const pane = document.querySelector('.settings-pane[data-settings-pane="appearance"]');
      const select = pane.querySelector('#iconScaleSelect');
      const rows = [...pane.querySelectorAll('.setting-row')];
      const rect = (node) => node.getBoundingClientRect();
      const first = rows[0];
      const second = rows[1];
      const firstStrong = first.querySelector('.setting-text strong');
      const firstNote = first.querySelector('.setting-text span');
      const secondStrong = second.querySelector('.setting-text strong');
      const firstDivider = rect(first).top;
      const secondDivider = rect(second).top;
      const paletteActions = pane.querySelector('#appearancePaletteActions');
      const paletteHeading = pane.querySelector('.setting-block .field-label');
      const iconActions = pane.querySelector('#appearanceIconActions');
      const iconFieldLabel = pane.querySelector('#appearanceIconActions + .field > span');
      return {
        count: rows.length,
        paletteActionsToHeading: Math.round((rect(paletteHeading).top - rect(paletteActions).bottom) * 10) / 10,
        iconActionsToField: Math.round((rect(iconFieldLabel).top - rect(iconActions).bottom) * 10) / 10,
        selectToDivider: Math.round((firstDivider - rect(select).bottom) * 10) / 10,
        dividerToText: Math.round((rect(firstStrong).top - firstDivider) * 10) / 10,
        textToNextDivider: Math.round((secondDivider - rect(firstNote).bottom) * 10) / 10,
        dividerToNextText: Math.round((rect(secondStrong).top - secondDivider) * 10) / 10,
        firstTopPadding: getComputedStyle(first).paddingTop,
        firstBottomPadding: getComputedStyle(first).paddingBottom,
      };
    });
    assert.ok(managerAppearance.count >= 2, 'менеджер: в оформлении есть переключатели');
    assert.ok(managerAppearance.paletteActionsToHeading >= 12, `менеджер: интервал до «Набор иконок» ${managerAppearance.paletteActionsToHeading}`);
    assert.ok(managerAppearance.iconActionsToField >= 12, `менеджер: интервал до «Размер иконок» ${managerAppearance.iconActionsToField}`);
    assert.ok(managerAppearance.selectToDivider >= 9, `менеджер: отступ от селекта до разделителя ${managerAppearance.selectToDivider}`);
    assert.ok(managerAppearance.dividerToText >= 9, `менеджер: отступ от разделителя до текста ${managerAppearance.dividerToText}`);
    assert.ok(managerAppearance.textToNextDivider >= 9, `менеджер: отступ от текста до разделителя ${managerAppearance.textToNextDivider}`);
    assert.ok(managerAppearance.dividerToNextText >= 9, `менеджер: отступ от разделителя до текста ${managerAppearance.dividerToNextText}`);
    assert.ok(
      parseFloat(managerAppearance.firstTopPadding) >= 9 && parseFloat(managerAppearance.firstBottomPadding) >= 9,
      'менеджер: симметричные отступы строки настройки',
    );

    console.log('SETTINGS TEST PASSED');

    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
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
  console.error('SETTINGS TEST FAILED', error);
  process.exitCode = 1;
});
