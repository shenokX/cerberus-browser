'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-sw');
const fixture = path.join(root, '.test-output', 'extension-empty-sw');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(fixture, { recursive: true, force: true });
  fs.mkdirSync(fixture, { recursive: true });
  fs.writeFileSync(
    path.join(fixture, 'manifest.json'),
    JSON.stringify(
      {
        manifest_version: 3,
        name: 'Empty SW Test',
        version: '1.0.0',
        background: { service_worker: 'sw.js' },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(fixture, 'sw.js'), "console.log('empty sw alive');\n");

  const logs = [];
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['.', '--dev'],
    cwd: root,
    env: {
      ...process.env,
      CERBERUS_DATA_DIR: dataDir,
      CERBERUS_TEST: '1',
      CERBERUS_ALLOW_MULTI: '1',
      ELECTRON_ENABLE_LOGGING: '1',
    },
    timeout: 40000,
  });
  app.process().stdout.on('data', (chunk) => logs.push(`[main] ${chunk}`));
  app.process().stderr.on('data', (chunk) => logs.push(`[main] ${chunk}`));
  await delay(2500);

  const profile = await app.evaluate((_electron) => {
    const test = globalThis.__cerberusTest;
    return test.profileStore.create({ name: 'SW', color: 'cedar', icon: 'user' });
  });
  console.log('profile', profile.id);
  await app.evaluate(async (_electron, { profileId }) => {
    await globalThis.__cerberusTest.openProfile(profileId);
  }, { profileId: profile.id });
  await delay(2500);

  const loaded = await app.evaluate(async (_electron, { profileId, sourcePath }) => {
    const test = globalThis.__cerberusTest;
    const manager = test.extensionManager;
    const record = await manager.installForProfile(profileId, sourcePath);
    const session = test.getSession(profileId);
    return {
      record,
      loaded: session.extensions.getAllExtensions().map((extension) => ({
        id: extension.id,
        name: extension.name,
      })),
    };
  }, { profileId: profile.id, sourcePath: fixture });
  console.log('loaded', JSON.stringify(loaded, null, 2));
  await delay(4000);

  console.log('logs', logs.join('').slice(0, 6000));
  await app.close();
}

main().catch((error) => {
  console.error('SW DEBUG FAILED', error);
  process.exitCode = 1;
});
