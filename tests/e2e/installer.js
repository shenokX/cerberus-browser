'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {
  connect,
  delay,
  evaluate,
  findTarget,
  killProcessTree,
  waitForExpression,
} = require('./cdp');

const root = path.resolve(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const installerPath = path.join(root, 'dist', `CerberusSetup-${pkg.version}-x64.exe`);
const installDir = path.join(root, '.install-test', 'Цербер');
const installedExe = path.join(installDir, 'Cerberus.exe');
const uninstaller = path.join(installDir, 'Uninstall Cerberus.exe');
const testLocalAppData = path.join(root, '.test-localappdata');
const testDataDir = path.join(testLocalAppData, 'Cerberus');
const realDataDir = path.join(process.env.LOCALAPPDATA, 'Cerberus');
const shortcutPath = path.join(
  process.env.APPDATA,
  'Microsoft',
  'Windows',
  'Start Menu',
  'Programs',
  'Cerberus.lnk',
);
const markerPath = path.join(realDataDir, 'installer-test-marker.txt');

async function waitFor(check, timeout, label) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await check();
    if (value) {
      return value;
    }
    await delay(300);
  }
  throw new Error(`Не дождались: ${label}`);
}

function powershell(script) {
  const output = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${script}`],
    { encoding: 'utf8' },
  );
  const text = output.charCodeAt(0) === 0xfeff ? output.slice(1) : output;
  return text.trim();
}

function uninstallEntries() {
  const raw = powershell(
    "$items = @(); Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue; if ($p.DisplayName) { $items += [pscustomobject]@{ Key=$_.PSChildName; Name=$p.DisplayName; Version=$p.DisplayVersion; Publisher=$p.Publisher; Uninstall=$p.UninstallString } } }; $items | ConvertTo-Json -Depth 3 -Compress",
  );
  if (!raw) {
    return [];
  }
  const data = JSON.parse(raw);
  return (Array.isArray(data) ? data : [data]).filter((item) => /Cerberus/i.test(item.Name));
}

function shortcutTarget() {
  const script = `$shell = New-Object -ComObject WScript.Shell; $link = $shell.CreateShortcut('${shortcutPath.replace(
    /'/g,
    "''",
  )}'); [pscustomobject]@{ Target=$link.TargetPath; WorkDir=$link.WorkingDirectory } | ConvertTo-Json -Compress`;
  return JSON.parse(powershell(script));
}

function installedProcesses() {
  const raw = powershell(
    "Get-CimInstance Win32_Process -Filter \"Name='Cerberus.exe'\" | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress",
  );
  if (!raw) {
    return [];
  }
  const data = JSON.parse(raw);
  return (Array.isArray(data) ? data : [data]).filter((item) => item.ExecutablePath);
}

function stopInstalledProcesses() {
  for (const item of installedProcesses()) {
    const executable = String(item.ExecutablePath || '').toLowerCase();
    if (executable.startsWith(installDir.toLowerCase())) {
      try {
        execFileSync('taskkill.exe', ['/PID', String(item.ProcessId), '/T', '/F'], {
          stdio: 'ignore',
        });
      } catch {
        // Процесс мог завершиться между перечислением и завершением.
      }
    }
  }
}

function installedProcessesInDir() {
  return installedProcesses().filter((item) =>
    String(item.ExecutablePath || '')
      .toLowerCase()
      .startsWith(installDir.toLowerCase()),
  );
}

async function waitForInstalledExit() {
  await waitFor(
    () => installedProcessesInDir().length === 0,
    20000,
    'завершение установленного приложения',
  );
}

function readProfiles() {
  const dir = path.join(testDataDir, 'profiles');
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const file = path.join(dir, entry.name, 'profile.json');
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    })
    .filter(Boolean);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function launchInstalled() {
  const port = await freePort();
  const child = spawn(installedExe, [`--remote-debugging-port=${port}`], {
    cwd: installDir,
    env: {
      ...process.env,
      LOCALAPPDATA: testLocalAppData,
      CERBERUS_TEST: '1',
      CERBERUS_ALLOW_MULTI: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(chunk.toString()));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString()));
  try {
    const target = await findTarget(port, 'manager/index.html', 40000);
    const manager = connect(target.webSocketDebuggerUrl);
    await manager.ready;
    await manager.send('Runtime.enable');
    await waitForExpression(
      manager,
      "Boolean(document.querySelector('#sidebarDataPath')?.title)",
      20000,
    );
    return { child, manager, port, logs };
  } catch (error) {
    killProcessTree(child.pid);
    throw error;
  }
}

async function verifyLaunchAndData() {
  const session = await launchInstalled();
  let browser = null;
  try {
    let profiles = readProfiles();
    if (profiles.length === 0) {
      await evaluate(session.manager, "document.querySelector('#newProfileBtn').click()");
      await waitForExpression(
        session.manager,
        "Boolean(document.querySelector('.modal input'))",
        10000,
      );
      await evaluate(
        session.manager,
        `(() => {
          const input = document.querySelector('.modal input');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, 'Обновление');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return input.value;
        })()`,
      );
      await evaluate(
        session.manager,
        "document.querySelector('.modal button[type=\"submit\"]').click()",
      );
      await waitForExpression(
        session.manager,
        "document.querySelectorAll('.profile-card').length >= 1",
        10000,
      );
      profiles = readProfiles();
    }
    assert.ok(profiles.length >= 1, 'профиль создан или сохранён');
    const profile = profiles[0];
    await evaluate(
      session.manager,
      "document.querySelector('.profile-card .btn-primary').click()",
    );
    const browserTarget = await findTarget(session.port, 'chrome/index.html', 30000);
    browser = connect(browserTarget.webSocketDebuggerUrl);
    await browser.ready;
    await browser.send('Runtime.enable');
    await waitForExpression(browser, "Boolean(document.querySelector('#addressInput'))", 15000);
    const profileFile = path.join(testDataDir, 'profiles', profile.id, 'profile.json');
    assert.ok(fs.existsSync(profileFile), 'профиль лежит в каталоге данных');
    await evaluate(session.manager, "document.querySelector('#quitBtn').click()");
    await waitForExpression(session.manager, "Boolean(document.querySelector('.modal'))", 5000);
    const confirmed = await evaluate(
      session.manager,
      `(() => {
        const buttons = [...document.querySelectorAll('.modal button')];
        const quit = buttons.find((button) => button.textContent.trim() === 'Выйти');
        if (!quit) {
          return false;
        }
        quit.click();
        return true;
      })()`,
    );
    assert.equal(confirmed, true, 'кнопка выхода найдена');
    await waitFor(
      () => session.child.exitCode !== null,
      20000,
      'завершение установленного приложения',
    );
    return { version: pkg.version, profile };
  } finally {
    if (browser) {
      browser.close();
    }
    session.manager.close();
    if (session.child.exitCode === null) {
      killProcessTree(session.child.pid);
      await delay(1000);
    }
    if (session.logs.length > 0) {
      const text = session.logs.join('');
      const failed = text.match(/\[cerberus\] [^\n]*error[^\n]*/gi);
      if (failed) {
        console.error(failed.join('\n'));
      }
    }
  }
}

async function main() {
  assert.ok(fs.existsSync(installerPath), `установщик найден: ${installerPath}`);
  fs.mkdirSync(path.dirname(installDir), { recursive: true });
  fs.mkdirSync(realDataDir, { recursive: true });
  fs.writeFileSync(markerPath, 'Cerberus installer preservation test\n', 'utf8');

  const existing = fs.existsSync(installedExe);
  if (existing) {
    const before = uninstallEntries();
    console.log('обновление поверх установленной версии:', before.map((item) => item.Version));
  }

  stopInstalledProcesses();
  await waitForInstalledExit();
  await delay(500);
  const install = spawnSync(installerPath, ['/S', `/D=${installDir}`], {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 300000,
  });
  assert.equal(install.status, 0, 'установщик завершился успешно');
  assert.ok(fs.existsSync(installedExe), 'Cerberus.exe установлен');
  assert.ok(fs.existsSync(uninstaller), 'деинсталлятор установлен');

  const entries = uninstallEntries();
  console.log('запись в списке приложений:', entries);
  assert.equal(entries.length, 1, 'одна запись в списке приложений');
  assert.equal(entries[0].Name, 'Cerberus');
  assert.equal(entries[0].Version, pkg.version);
  assert.ok(entries[0].Uninstall.includes('Uninstall Cerberus.exe'));

  assert.ok(fs.existsSync(shortcutPath), 'ярлык в меню Пуск создан');
  const shortcut = shortcutTarget();
  assert.equal(path.resolve(shortcut.Target), path.resolve(installedExe));
  assert.equal(path.resolve(shortcut.WorkDir), path.resolve(installDir));

  const first = await verifyLaunchAndData();
  console.log('запуск установленного приложения:', first.version, first.profile.name);

  const beforeUninstall = readProfiles();
  stopInstalledProcesses();
  await waitForInstalledExit();
  await delay(1000);
  const uninstall = spawnSync(uninstaller, ['/S'], {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 300000,
  });
  assert.equal(uninstall.status, 0, 'деинсталлятор завершился успешно');
  await waitFor(
    () => !fs.existsSync(installedExe),
    60000,
    'удаление файлов приложения',
  );
  await waitFor(
    () => !fs.existsSync(shortcutPath),
    30000,
    'удаление ярлыка',
  );
  await waitFor(
    () => uninstallEntries().length === 0,
    30000,
    'удаление записи из списка приложений',
  );
  assert.ok(fs.existsSync(markerPath), 'данные в LOCALAPPDATA сохранены при удалении');
  assert.ok(fs.existsSync(testDataDir), 'каталог данных установленного приложения сохранён');
  const afterUninstall = readProfiles();
  assert.equal(afterUninstall.length, beforeUninstall.length, 'профили сохранены после удаления');
  console.log('удаление с сохранением данных: профилей', afterUninstall.length);

  const reinstall = spawnSync(installerPath, ['/S', `/D=${installDir}`], {
    stdio: 'inherit',
    windowsHide: true,
    timeout: 300000,
  });
  assert.equal(reinstall.status, 0, 'повторная установка завершилась успешно');
  assert.ok(fs.existsSync(installedExe), 'Cerberus.exe установлен повторно');
  const second = await verifyLaunchAndData();
  assert.equal(second.profile.id, first.profile.id, 'профиль сохранился после переустановки');
  console.log('повторная установка: профиль', second.profile.name, 'сохранён');

  fs.rmSync(markerPath, { force: true });
  console.log('INSTALLER TEST PASSED');
}

main().catch((error) => {
  console.error('INSTALLER TEST FAILED', error);
  process.exitCode = 1;
});
