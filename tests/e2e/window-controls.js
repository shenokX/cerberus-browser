'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const execFileAsync = promisify(execFile);
const nativeTooltips = process.argv.includes('--native-tooltips');

async function assertWindowControls(app, page, testWidth) {
  const nativeWindow = await app.browserWindow(page);
  const windowId = await nativeWindow.evaluate((win) => win.id);
  const handle = await app.evaluate(({ BrowserWindow, screen }, { id, testWidth }) => {
    const win = BrowserWindow.fromId(id);
    const { workArea } = screen.getDisplayMatching(win.getBounds());
    const width = Math.min(testWidth, workArea.width - 40);
    win.setBounds({
      x: workArea.x + workArea.width - width,
      y: workArea.y + 37,
      width,
      height: Math.min(820, workArea.height - 70),
    });
    win.show();
    win.focus();
    return win.getNativeWindowHandle().readBigUInt64LE().toString();
  }, { id: windowId, testWidth });
  await delay(300);
  const out = path.join(root, '.test-output');
  const windowName = page.url().includes('/manager/') ? 'manager' : 'browser';
  const controls = page.getByRole('group', { name: 'Управление окном' });
  const minimize = controls.getByRole('button', { name: 'Свернуть', exact: true });
  const maximize = controls.getByRole('button', { name: 'Развернуть', exact: true });
  const restore = controls.getByRole('button', { name: 'Восстановить размер', exact: true });
  const close = controls.getByRole('button', { name: 'Закрыть', exact: true });

  async function assertSingleTooltipSource() {
    assert.equal(await page.evaluate(() => navigator.windowControlsOverlay?.visible ?? false), false);
    assert.equal(await controls.getByRole('button').count(), 3);
    assert.equal(await controls.locator('[title]').count(), 3);
    assert.equal(await controls.getByRole('tooltip').count(), 0);
  }

  async function assertSingleTooltip(button, label, screenshot) {
    assert.equal(await button.getAttribute('title'), label);
    if (!nativeTooltips) {
      return;
    }
    const bounds = await button.boundingBox();
    assert.ok(bounds, `Окно ${windowName}, кнопка «${label}» видима`);
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-File',
      path.join(root, 'tests', 'helpers', 'caption-tooltip.ps1'),
      '-Handle', handle,
      '-TargetX', String(Math.round(bounds.x + bounds.width / 2)),
      '-TargetY', String(Math.round(bounds.y + bounds.height / 2)),
      ...(screenshot ? ['-Screenshot', screenshot] : []),
    ], { windowsHide: true, timeout: 20000 });
    const { count, tooltips } = JSON.parse(stdout);
    assert.equal(count, 1, `Окно ${windowName}, подсказки кнопки «${label}»: ${tooltips.join(', ')}`);
  }

  await minimize.waitFor();
  await assertSingleTooltipSource();
  await assertSingleTooltip(minimize, 'Свернуть');
  await assertSingleTooltip(maximize, 'Развернуть');
  await assertSingleTooltip(close, 'Закрыть', path.join(out, `caption-tooltip-${windowName}.png`));

  await maximize.click();
  await restore.waitFor();
  assert.equal(await nativeWindow.evaluate((win) => win.isMaximized()), true);
  await assertSingleTooltipSource();
  await assertSingleTooltip(restore, 'Восстановить размер');
  await restore.click();
  await maximize.waitFor();
  assert.equal(await nativeWindow.evaluate((win) => win.isMaximized()), false);

  await minimize.press('Enter');
  for (let attempt = 0; attempt < 20; attempt++) {
    if (await nativeWindow.evaluate((win) => win.isMinimized())) {
      break;
    }
    await delay(100);
  }
  assert.equal(await nativeWindow.evaluate((win) => win.isMinimized()), true);
  await nativeWindow.evaluate((win) => win.restore());

  await Promise.all([
    page.waitForEvent('close'),
    close.click(),
  ]);
}

async function main() {
  if (nativeTooltips) {
    fs.mkdirSync(path.join(root, '.test-output'), { recursive: true });
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-window-controls-'));
  let app;
  try {
    app = await electron.launch({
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
    const manager = await app.firstWindow();
    const browserWindow = app.waitForEvent('window', (page) => page.url().includes('/chrome/'));
    await app.evaluate(async () => {
      const test = globalThis.__cerberusTest;
      const profile = test.profileStore.create({ name: 'Кнопки окна', color: 'cyan' });
      await test.openProfile(profile.id);
    });
    const browser = await browserWindow;
    await assertWindowControls(app, browser, 1050);
    await assertWindowControls(app, manager, 900);
    console.log('WINDOW CONTROLS TEST PASSED');
  } finally {
    await app?.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

main().catch((error) => {
  console.error('WINDOW CONTROLS TEST FAILED', error);
  process.exitCode = 1;
});
