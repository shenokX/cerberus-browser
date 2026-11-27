'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  connect,
  delay,
  evaluate,
  findTarget,
  killProcessTree,
  screenshot,
  waitForExpression,
} = require('./cdp');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-packaged');
const exe = process.env.CERBERUS_EXE
  ? path.resolve(process.env.CERBERUS_EXE)
  : path.join(root, 'dist', 'win-unpacked', 'Cerberus.exe');
const port = Number(process.env.CERBERUS_DEBUG_PORT || 9333);
const attach = process.env.CERBERUS_ATTACH === '1';
const shotDir = path.join(root, '.test-output');

async function main() {
  if (!attach && !fs.existsSync(exe)) {
    throw new Error(`Сборка не найдена: ${exe}. Сначала выполните npm.cmd run pack`);
  }
  if (!attach) {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  fs.mkdirSync(shotDir, { recursive: true });

  const child = attach
    ? null
    : spawn(exe, [`--remote-debugging-port=${port}`], {
        cwd: path.dirname(exe),
        env: {
          ...process.env,
          CERBERUS_DATA_DIR: dataDir,
          CERBERUS_TEST: '1',
          CERBERUS_ALLOW_MULTI: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
  const logs = [];
  if (child) {
    child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
    child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  }

  let manager = null;
  let browser = null;
  try {
    const managerTarget = await findTarget(port, 'manager/index.html', 40000);
    manager = connect(managerTarget.webSocketDebuggerUrl);
    await manager.ready;
    await manager.send('Runtime.enable');
    await waitForExpression(manager, "document.body.innerText.includes('Профили')", 15000);
    await waitForExpression(
      manager,
      "Boolean(document.querySelector('#sidebarDataPath')?.title)",
      15000,
    );

    await evaluate(manager, "document.querySelector('#newProfileBtn').click()");
    await waitForExpression(manager, "Boolean(document.querySelector('.modal input'))", 10000);
    await evaluate(
      manager,
      `(() => {
        const input = document.querySelector('.modal input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'Проверка сборки');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return input.value;
      })()`,
    );
    await evaluate(manager, "document.querySelector('.modal button[type=\"submit\"]').click()");
    await waitForExpression(
      manager,
      "document.querySelectorAll('.profile-card').length === 1",
      10000,
    );
    await evaluate(manager, "document.querySelector('.profile-card .btn-primary').click()");

    const browserTarget = await findTarget(port, 'chrome/index.html', 30000);
    browser = connect(browserTarget.webSocketDebuggerUrl);
    await browser.ready;
    await browser.send('Runtime.enable');
    await waitForExpression(browser, "document.body.innerText.includes('Новая вкладка')", 15000);

    await screenshot(manager, path.join(shotDir, 'packaged-manager.png'));
    await screenshot(browser, path.join(shotDir, 'packaged-browser.png'));
    console.log('PACKAGED TEST PASSED');
  } finally {
    if (browser) {
      browser.close();
    }
    if (manager) {
      manager.close();
    }
    if (child) {
      killProcessTree(child.pid);
    }
    await delay(1000);
    if (logs.length > 0) {
      const text = logs.join('');
      const failed = text.match(/\[cerberus\] [^\n]*error[^\n]*/gi);
      if (failed) {
        console.error(failed.join('\n'));
      }
    }
  }
}

main().catch((error) => {
  console.error('PACKAGED TEST FAILED', error);
  process.exitCode = 1;
});
