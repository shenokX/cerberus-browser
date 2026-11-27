'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-burn');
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

function page(title) {
  return `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`;
}

async function startServer(host, title) {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page(title));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return { server, url: `http://${host}:${server.address().port}/` };
}

async function pageState(app, profileId) {
  return app.evaluate(async (_electron, { id }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    const tab = controller ? controller.activeTab() : null;
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) {
      return null;
    }
    return tab.view.webContents.executeJavaScript(`({
      cookie: document.cookie,
      local: localStorage.getItem('burn-test'),
      title: document.title,
      href: location.href,
    })`);
  }, { id: profileId });
}

async function navigate(app, profileId, url, title) {
  await app.evaluate(async (_electron, { id, target }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    controller.navigateToUrl(target);
  }, { id: profileId, target: url });
  await waitFor(
    async () => {
      const state = await pageState(app, profileId);
      return state && state.title === title ? state : null;
    },
    15000,
    `загрузка ${title}`,
  );
}

async function setSiteData(app, profileId, cookie, local) {
  return app.evaluate(async (_electron, { id, cookieValue, localValue }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    const tab = controller.activeTab();
    return tab.view.webContents.executeJavaScript(`(() => {
      document.cookie = '${cookieValue}; path=/';
      localStorage.setItem('burn-test', '${localValue}');
      return { cookie: document.cookie, local: localStorage.getItem('burn-test') };
    })()`);
  }, { id: profileId, cookieValue: cookie, localValue: local });
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const siteA = await startServer('127.0.0.1', 'Сайт A');
  const siteB = await startServer('localhost', 'Сайт B');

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
    await waitFor(
      () => app.windows().some((win) => win.url().includes('manager/index.html')),
      20000,
      'окно менеджера',
    );

    const profile = await app.evaluate((_electron) => {
      return globalThis.__cerberusTest.profileStore.create({
        name: 'Сгорающий',
        color: 'pink',
        icon: 'fire',
        type: 'burn',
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
    await navigate(app, profileId, siteA.url, 'Сайт A');
    await setSiteData(app, profileId, 'site-a=1', 'a');
    await app.evaluate(async (_electron, { id }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      await controller.toggleBookmark();
    }, { id: profileId });

    await navigate(app, profileId, siteB.url, 'Сайт B');
    await setSiteData(app, profileId, 'site-b=1', 'b');
    const fireproof = await app.evaluate(async (_electron, { id }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      await controller.addFireproofSite('localhost');
      return globalThis.__cerberusTest.profileStore.get(id).fireproofSites;
    }, { id: profileId });
    assert.deepEqual(fireproof, ['localhost']);

    const before = await app.evaluate((_electron, { id }) => {
      const profile = globalThis.__cerberusTest.profileStore.get(id);
      const runtime = globalThis.__cerberusTest.getRuntime(id);
      return {
        burnPending: profile.burnPending,
        history: runtime.historyStore.data.entries.length,
        bookmarks: runtime.bookmarkStore.data.items.length,
      };
    }, { id: profileId });
    assert.equal(before.burnPending, true, 'сгорающий профиль помечен при открытии');
    assert.ok(before.history >= 2, 'история записана');
    assert.equal(before.bookmarks, 1, 'закладка сохранена');

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.closeProfile(id, { showManagerAfter: false });
    }, { id: profileId });

    const closed = await waitFor(
      async () => {
        return app.evaluate(async (_electron, { id }) => {
          const profile = globalThis.__cerberusTest.profileStore.get(id);
          if (profile.burnPending) {
            return null;
          }
          const session = globalThis.__cerberusTest.getSession(id);
          const cookies = await session.cookies.get({});
          return {
            history: globalThis.__cerberusTest.getRuntime(id).historyStore.data.entries.length,
            cookies: cookies.map((item) => `${item.domain}:${item.name}`),
          };
        }, { id: profileId });
      },
      20000,
      'сжигание при закрытии',
    );
    assert.equal(closed.history, 0, 'история удалена');
    assert.equal(closed.cookies.includes('127.0.0.1:site-a'), false, 'cookie сайта A удалён');
    assert.equal(closed.cookies.includes('localhost:site-b'), true, 'cookie огнеупорного сайта B сохранён');

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.openProfile(id);
    }, { id: profileId });
    await waitFor(
      () => app.windows().some((win) => win.url().includes('chrome/index.html')),
      20000,
      'повторное окно профиля',
    );

    await navigate(app, profileId, siteA.url, 'Сайт A');
    const stateA = await pageState(app, profileId);
    assert.equal(stateA.cookie, '', 'вход на сайт A сброшен');
    assert.equal(stateA.local, null, 'localStorage сайта A удалён');

    await navigate(app, profileId, siteB.url, 'Сайт B');
    const stateB = await pageState(app, profileId);
    assert.match(stateB.cookie, /site-b=1/, 'вход на огнеупорный сайт B сохранён');
    assert.equal(stateB.local, 'b', 'localStorage огнеупорного сайта B сохранён');

    const kept = await app.evaluate((_electron, { id }) => {
      const runtime = globalThis.__cerberusTest.getRuntime(id);
      return {
        bookmarks: runtime.bookmarkStore.data.items.length,
        fireproofSites: globalThis.__cerberusTest.profileStore.get(id).fireproofSites,
      };
    }, { id: profileId });
    assert.equal(kept.bookmarks, 1, 'закладка пережила сжигание');
    assert.deepEqual(kept.fireproofSites, ['localhost']);

    await navigate(app, profileId, siteA.url, 'Сайт A');
    await setSiteData(app, profileId, 'site-a=2', 'a2');
    await app.evaluate(async (_electron, { id }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      await controller.burnData('all');
    }, { id: profileId });

    const afterBurn = await waitFor(
      async () => {
        return app.evaluate(async (_electron, { id }) => {
          const runtime = globalThis.__cerberusTest.getRuntime(id);
          const session = globalThis.__cerberusTest.getSession(id);
          const cookies = await session.cookies.get({});
          return {
            history: runtime.historyStore.data.entries.length,
            cookies: cookies.map((item) => `${item.domain}:${item.name}`),
          };
        }, { id: profileId });
      },
      15000,
      'сжигание кнопкой',
    );
    assert.equal(afterBurn.history, 0, 'история удалена кнопкой');
    assert.equal(afterBurn.cookies.includes('127.0.0.1:site-a'), false);
    assert.equal(afterBurn.cookies.includes('localhost:site-b'), true);

    console.log('BURN TEST PASSED');
    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(2000);
    await app.close().catch(() => {});
    app = null;
  } finally {
    siteA.server.close();
    siteB.server.close();
    if (app) {
      await app.close().catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error('BURN TEST FAILED', error);
  process.exitCode = 1;
});
