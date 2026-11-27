'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-accounts');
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

async function openProfile(app, profileId) {
  await app.evaluate(async (_electron, { id }) => {
    await globalThis.__cerberusTest.openProfile(id);
  }, { id: profileId });
  await waitFor(
    () => app.windows().some((win) => win.url().includes('chrome/index.html')),
    20000,
    'окно профиля',
  );
}

async function closeProfile(app, profileId) {
  await app.evaluate(async (_electron, { id }) => {
    await globalThis.__cerberusTest.closeProfile(id);
  }, { id: profileId });
  await waitFor(
    () => app.evaluate((_electron, { id }) => {
      return globalThis.__cerberusTest
        .getControllers()
        .filter((item) => item.profile.id === id).length === 0;
    }, { id: profileId }),
    15000,
    'закрытие профиля',
  );
}

async function openUrl(app, profileId, url) {
  await app.evaluate(async (_electron, { id, target }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    controller.navigateToUrl(target);
  }, { id: profileId, target: url });
  await waitFor(
    () => app.evaluate((_electron, { id, target }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      const tab = controller ? controller.activeTab() : null;
      return Boolean(tab && tab.url === target && !tab.loading);
    }, { id: profileId, target: url }),
    15000,
    `загрузка ${url}`,
  );
}

async function pageText(app, profileId) {
  return app.evaluate(async (_electron, { id }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    const tab = controller ? controller.activeTab() : null;
    if (!tab || !tab.view) {
      return null;
    }
    return tab.view.webContents.executeJavaScript('document.body.innerText.trim()');
  }, { id: profileId });
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/login') {
      const user = url.searchParams.get('user') || 'none';
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': `account=${user}; Path=/; HttpOnly; SameSite=Lax`,
      });
      response.end(
        `<!doctype html><html><head><title>Вход</title></head><body>Вход ${user}</body></html>`,
      );
      return;
    }
    const cookie = String(request.headers.cookie || '');
    const match = /(?:^|;\s*)account=([^;]+)/.exec(cookie);
    const account = match ? match[1] : 'none';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><head><title>Аккаунт</title></head><body>Аккаунт ${account}</body></html>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  let app = null;
  try {
    app = await launch();
    const work = await app.evaluate((_electron) => {
      return globalThis.__cerberusTest.profileStore.create({
        name: 'Работа',
        color: 'cedar',
        icon: 'briefcase',
      });
    });
    const personal = await app.evaluate((_electron) => {
      return globalThis.__cerberusTest.profileStore.create({
        name: 'Личное',
        color: 'ocean',
        icon: 'home',
      });
    });

    await openProfile(app, work.id);
    await openUrl(app, work.id, `${base}/login?user=work`);
    await openUrl(app, work.id, `${base}/whoami`);
    const workAccount = await pageText(app, work.id);
    assert.equal(workAccount, 'Аккаунт work');
    await closeProfile(app, work.id);

    await openProfile(app, personal.id);
    await openUrl(app, personal.id, `${base}/login?user=personal`);
    await openUrl(app, personal.id, `${base}/whoami`);
    const personalAccount = await pageText(app, personal.id);
    assert.equal(personalAccount, 'Аккаунт personal');
    await closeProfile(app, personal.id);

    await openProfile(app, work.id);
    await openUrl(app, work.id, `${base}/whoami`);
    const workAgain = await pageText(app, work.id);
    assert.equal(workAgain, 'Аккаунт work');
    console.log('ACCOUNTS TEST PASSED');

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
  console.error('ACCOUNTS TEST FAILED', error);
  process.exitCode = 1;
});
