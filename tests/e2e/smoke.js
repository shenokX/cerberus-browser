'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data');
const shotDir = path.join(root, '.test-output');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function attachLogs(win, label, sink) {
  win.on('console', (message) => sink.push(`[${label} console ${message.type()}] ${message.text()}`));
  win.on('pageerror', (error) => sink.push(`[${label} pageerror] ${error.message}`));
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(shotDir, { recursive: true });

  const server = http.createServer((request, response) => {
    if (request.url === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><head><title>Cerberus test page</title></head><body><h1>Cerberus test page</h1><p>${request.url}</p></body></html>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const testUrl = `http://127.0.0.1:${port}/hello`;

  const logs = [];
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

    app.process().stdout.on('data', (chunk) => logs.push(`[main] ${chunk.toString()}`));
    app.process().stderr.on('data', (chunk) => logs.push(`[main] ${chunk.toString()}`));

    await delay(2500);
    let windows = app.windows();
    console.log('windows after start:', windows.length);
    for (const win of windows) {
      attachLogs(win, 'manager', logs);
      console.log('window:', await win.title(), win.url());
    }

    const manager = windows.find((win) => win.url().includes('manager/index.html'));
    if (!manager) {
      throw new Error('Manager window not found');
    }
    await manager.waitForSelector('#newProfileBtn');
    await delay(800);
    console.log('manager text:', (await manager.locator('body').innerText()).slice(0, 1200));
    await manager.screenshot({ path: path.join(shotDir, 'manager-empty.png') });

    await manager.click('#newProfileBtn');
    await manager.waitForSelector('.modal input.text-input');
    await manager.fill('.modal input.text-input', 'Работа');
    await manager.click('.modal button[type="submit"]');
    await manager.waitForSelector('.profile-card');
    console.log('profile cards:', await manager.locator('.profile-card').count());
    await delay(400);
    await manager.screenshot({ path: path.join(shotDir, 'manager-profile.png') });

    await manager.click('.profile-card .btn-primary');
    const browser = await (async () => {
      const started = Date.now();
      while (Date.now() - started < 20000) {
        const found = app.windows().find((win) => win.url().includes('chrome/index.html'));
        if (found) {
          return found;
        }
        await delay(250);
      }
      return null;
    })();

    windows = app.windows();
    console.log('windows after open:', windows.length);
    for (const win of windows) {
      console.log('window:', await win.title(), win.url());
    }
    if (!browser) {
      throw new Error('Browser window not found');
    }
    await browser.waitForSelector('#addressInput');
    attachLogs(browser, 'browser', logs);
    await delay(800);
    await browser.screenshot({ path: path.join(shotDir, 'browser-newtab.png') });
    console.log('browser text:', (await browser.locator('body').innerText()).slice(0, 1200));

    await browser.fill('#addressInput', testUrl);
    await browser.press('#addressInput', 'Enter');
    await delay(2500);
    console.log('browser url after navigate:', await browser.inputValue('#addressInput'));
    await browser.screenshot({ path: path.join(shotDir, 'browser-page.png') });

    const state = await app.evaluate(() => {
      const test = globalThis.__cerberusTest;
      const controllers = test.getControllers();
      return {
        profiles: test.profileStore.list().map((profile) => ({
          id: profile.id,
          name: profile.name,
        })),
        controllers: controllers.map((controller) => ({
          profile: controller.profile.name,
          tabs: [...controller.tabs.values()].map((tab) => ({
            url: tab.url,
            title: tab.title,
            view: Boolean(tab.view),
          })),
        })),
      };
    });
    console.log('main state:', JSON.stringify(state, null, 2));

    const pageState = await app.evaluate(async () => {
      const test = globalThis.__cerberusTest;
      const controller = test.getControllers()[0];
      const tab = [...controller.tabs.values()].find((item) => item.view);
      if (!tab) {
        return null;
      }
      return tab.view.webContents.executeJavaScript(
        '({ title: document.title, url: location.href, text: document.body.innerText })',
      );
    });
    console.log('page state:', pageState);

    await browser.click('#menuBtn');
    await browser.screenshot({ path: path.join(shotDir, 'browser-menu.png') });
    await browser.click('#menuPopup .menu-item:has-text("История")');
    await delay(1000);
    console.log('page text:', (await browser.locator('#page').innerText()).slice(0, 1000));
    await browser.screenshot({ path: path.join(shotDir, 'browser-history.png') });

    await browser.click('.tab.is-active .tab-close');
    await delay(500);

    await browser.click('#extensionsBtn');
    await delay(1000);
    console.log('extensions page:', (await browser.locator('#page').innerText()).slice(0, 1600));
    await browser.screenshot({ path: path.join(shotDir, 'browser-extensions.png') });
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
    server.close();
    console.log('logs:');
    console.log(logs.join(''));
  }
}

main().catch((error) => {
  console.error('SMOKE FAILED', error);
  process.exitCode = 1;
});
