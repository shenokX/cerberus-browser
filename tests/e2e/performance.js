'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-perf');
const packagedDataDir = path.join(root, '.test-data-perf-packaged');
const sourceExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const packagedExe = path.join(root, 'dist', 'win-unpacked', 'Cerberus.exe');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeout, label) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await check();
    if (value) {
      return value;
    }
    await delay(100);
  }
  throw new Error(`Не дождались: ${label}`);
}

function mb(kilobytes) {
  return Math.round((kilobytes / 1024) * 10) / 10;
}

async function memory(app) {
  return app.evaluate((_electron) => {
    const metrics = _electron.app.getAppMetrics();
    return metrics.map((metric) => ({
      type: metric.type,
      pid: metric.pid,
      workingSetKb: metric.memory.workingSetSize,
      peakWorkingSetKb: metric.memory.peakWorkingSetSize,
    }));
  });
}

async function launch(executablePath, args, env, dataDirectory) {
  const started = Date.now();
  const app = await electron.launch({
    executablePath,
    args,
    cwd: root,
    env: {
      ...process.env,
      CERBERUS_DATA_DIR: dataDirectory,
      CERBERUS_TEST: '1',
      CERBERUS_ALLOW_MULTI: '1',
      ...env,
    },
    timeout: 60000,
  });
  const manager = await waitFor(
    () => app.windows().find((win) => win.url().includes('manager/index.html')),
    30000,
    'окно менеджера',
  );
  await manager.waitForLoadState('domcontentloaded');
  const mainUptimeMs = await app.evaluate((_electron) => Math.round(process.uptime() * 1000));
  return { app, coldStartMs: Date.now() - started, mainUptimeMs };
}

async function openProfile(app, profileId) {
  const started = Date.now();
  await app.evaluate(async (_electron, { id }) => {
    await globalThis.__cerberusTest.openProfile(id);
  }, { id: profileId });
  const browser = await waitFor(
    () => app.windows().find((win) => win.url().includes('chrome/index.html')),
    30000,
    'окно профиля',
  );
  await browser.waitForSelector('#addressInput');
  return { browser, openMs: Date.now() - started };
}

async function loadTabs(app, profileId, urls) {
  return app.evaluate(async (_electron, { id, list }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    const started = Date.now();
    const waitForUrl = async (url) => {
      const waitStarted = Date.now();
      while (Date.now() - waitStarted < 15000) {
        const tab = controller.activeTab();
        if (tab && tab.url === url && !tab.loading) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
    };
    controller.navigateToUrl(list[0]);
    await waitForUrl(list[0]);
    for (const url of list.slice(1)) {
      controller.addTab({ url, activate: true, focus: false });
      await waitForUrl(url);
    }
    controller.activateTab([...controller.tabs.keys()][0], { focus: false });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return {
      tabs: controller.tabs.size,
      loadMs: Date.now() - started,
      loadedViews: [...controller.tabs.values()].filter((tab) => tab.view).length,
    };
  }, { id: profileId, list: urls });
}

async function addLazyTabs(app, profileId, urls) {
  return app.evaluate((_electron, { id, list }) => {
    const controller = globalThis.__cerberusTest
      .getControllers()
      .find((item) => item.profile.id === id);
    for (const url of list) {
      controller.addTab({ url, activate: false, focus: false });
    }
    return {
      tabs: controller.tabs.size,
      loadedViews: [...controller.tabs.values()].filter((tab) => tab.view).length,
    };
  }, { id: profileId, list: urls });
}

async function createProfile(app, name) {
  return app.evaluate((_electron, { value }) => {
    return globalThis.__cerberusTest.profileStore.create({
      name: value,
      color: 'cedar',
      icon: 'briefcase',
    });
  }, { value: name });
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(packagedDataDir, { recursive: true, force: true });

  const server = http.createServer((request, response) => {
    const index = Number(new URL(request.url, 'http://127.0.0.1').searchParams.get('i') || 0);
    const blocks = Array.from({ length: 120 }, (_, block) =>
      `<section><h2>Блок ${block + 1}</h2><p>${'Текст страницы для замера памяти. '.repeat(12)}</p></section>`,
    ).join('');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<!doctype html><html><head><title>Страница ${index}</title></head><body><h1>Страница ${index}</h1>${blocks}</body></html>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const urls = Array.from({ length: 20 }, (_, index) => `http://127.0.0.1:${port}/page?i=${index + 1}`);

  const result = {
    environment: {
      os: 'Windows 11',
      cpu: 'Intel Core i5-10300H, 4 ядра, 8 потоков',
      ram: '16 ГБ',
      electron: '45.5.0',
      chromium: '156.0.8078.109',
      node: '26.13.1',
    },
  };

  let app = null;
  try {
    const source = await launch(sourceExe, ['.', '--dev'], {}, dataDir);
    app = source.app;
    result.sourceColdStartMs = source.coldStartMs;
    result.sourceMainUptimeMs = source.mainUptimeMs;

    const profileOne = await createProfile(app, 'Замер один');
    const openedOne = await openProfile(app, profileOne.id);
    result.profileOpenMs = openedOne.openMs;
    const loadedOne = await loadTabs(app, profileOne.id, urls);
    result.oneProfile = {
      tabs: loadedOne.tabs,
      loadedViews: loadedOne.loadedViews,
      loadAllMs: loadedOne.loadMs,
      processes: await memory(app),
    };
    result.oneProfile.totalMb = mb(
      result.oneProfile.processes.reduce((sum, item) => sum + item.workingSetKb, 0),
    );

    const profileTwo = await createProfile(app, 'Замер два');
    await openProfile(app, profileTwo.id);
    const lazyTwo = await addLazyTabs(app, profileTwo.id, urls.slice(1));
    result.twoProfilesLazy = {
      tabs: lazyTwo.tabs,
      loadedViews: lazyTwo.loadedViews,
      processes: await memory(app),
    };
    result.twoProfilesLazy.totalMb = mb(
      result.twoProfilesLazy.processes.reduce((sum, item) => sum + item.workingSetKb, 0),
    );

    await loadTabs(app, profileTwo.id, urls);
    await delay(1500);
    result.twoProfiles = {
      processes: await memory(app),
    };
    result.twoProfiles.totalMb = mb(
      result.twoProfiles.processes.reduce((sum, item) => sum + item.workingSetKb, 0),
    );

    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(2500);
    await app.close().catch(() => {});
    app = null;
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
  }

  let packaged = null;
  try {
    const launched = await launch(packagedExe, [], {}, packagedDataDir);
    packaged = launched.app;
    result.packagedColdStartMs = launched.coldStartMs;
    result.packagedMainUptimeMs = launched.mainUptimeMs;
    await packaged.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(2500);
    await packaged.close().catch(() => {});
    packaged = null;
  } finally {
    if (packaged) {
      await packaged.close().catch(() => {});
    }
  }

  fs.mkdirSync(path.join(root, '.test-output'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.test-output', 'performance.json'),
    `${JSON.stringify(result, null, 2)}\n`,
    'utf8',
  );
  console.log(JSON.stringify(result, null, 2));
  server.close();
}

main().catch((error) => {
  console.error('PERF TEST FAILED', error);
  process.exitCode = 1;
});
