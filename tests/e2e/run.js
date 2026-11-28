'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const logsDir = path.join(root, '.test-output');
const tests = [
  { name: 'smoke', file: 'tests/e2e/smoke.js', timeout: 180000 },
  { name: 'accounts', file: 'tests/e2e/accounts.js', timeout: 180000 },
  { name: 'extensions', file: 'tests/e2e/extensions.js', timeout: 300000 },
  { name: 'session', file: 'tests/e2e/session.js', timeout: 300000 },
  { name: 'windows', file: 'tests/e2e/windows.js', timeout: 180000 },
  { name: 'window-controls', file: 'tests/e2e/window-controls.js', timeout: 180000 },
  { name: 'settings', file: 'tests/e2e/settings.js', timeout: 180000 },
  { name: 'manager-settings', file: 'tests/e2e/manager-settings.js', timeout: 240000 },
  { name: 'data-location', file: 'tests/e2e/data-location.js', timeout: 240000 },
  { name: 'burn', file: 'tests/e2e/burn.js', timeout: 300000 },
  { name: 'find', file: 'tests/e2e/find.js', timeout: 180000 },
  { name: 'fullscreen', file: 'tests/e2e/fullscreen.js', timeout: 180000 },
  { name: 'bookmarks-bar', file: 'tests/e2e/bookmarks-bar.js', timeout: 180000 },
  { name: 'newtab-shortcuts', file: 'tests/e2e/newtab-shortcuts.js', timeout: 180000 },
  { name: 'overlays', file: 'tests/e2e/overlays.js', timeout: 180000 },
  { name: 'tabstrip', file: 'tests/e2e/tabstrip.js', timeout: 180000 },
  { name: 'passwords', file: 'tests/e2e/passwords.js', timeout: 180000 },
  { name: 'autofill', file: 'tests/e2e/autofill.js', timeout: 180000 },
  { name: 'freeze', file: 'tests/e2e/freeze.js', timeout: 240000 },
  { name: 'themes', file: 'tests/e2e/themes.js', timeout: 240000 },
  { name: 'installer', file: 'tests/e2e/installer.js', timeout: 600000 },
  { name: 'adblock', file: 'tests/e2e/adblock.js', timeout: 240000 },
];

fs.mkdirSync(logsDir, { recursive: true });

const results = [];
for (const test of tests) {
  const logFile = path.join(logsDir, `e2e-${test.name}.log`);
  console.log(`Запуск ${test.name}`);
  const started = Date.now();
  const run = spawnSync(process.execPath, [test.file], {
    cwd: root,
    encoding: 'utf8',
    timeout: test.timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  fs.writeFileSync(logFile, output, 'utf8');
  const passed = run.status === 0;
  results.push({
    name: test.name,
    passed,
    status: run.status,
    seconds: Math.round((Date.now() - started) / 1000),
    log: path.relative(root, logFile),
  });
  console.log(`${test.name}: ${passed ? 'успешно' : 'ошибка'}, ${results[results.length - 1].seconds} с`);
  if (!passed) {
    console.error(output.slice(-4000));
  }
}

console.log(JSON.stringify(results, null, 2));
const failed = results.filter((item) => !item.passed);
if (failed.length > 0) {
  console.error(`Провалено сценариев: ${failed.length}`);
  process.exitCode = 1;
}
