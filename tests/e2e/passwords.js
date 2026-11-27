'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const root = path.resolve(__dirname, '..', '..');
const dataDir = path.join(root, '.test-data-passwords');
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

async function main() {
  fs.rmSync(dataDir, { recursive: true, force: true });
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
        name: 'Пароли',
        color: 'violet',
        icon: 'key',
      });
    });

    const exported = await app.evaluate((_electron) => {
      const vault = globalThis.__cerberusTest.passwordVault;
      vault.save({ site: 'example.com', username: 'user', password: 'secret' });
      vault.save({
        site: 'shop.example.org',
        username: 'buyer,name',
        password: 'pass"word',
      });
      return vault.exportCsv();
    });
    assert.match(exported, /^name,url,username,password\r\n/);
    assert.match(exported, /example\.com,https:\/\/example\.com\/,user,secret/);
    assert.match(exported, /"buyer,name"/);
    assert.match(exported, /"pass""word"/);

    const imported = await app.evaluate((_electron, csv) => {
      const vault = globalThis.__cerberusTest.passwordVault;
      for (const item of vault.list()) {
        vault.remove(item.id);
      }
      const result = vault.importCsv(csv);
      const items = vault.list();
      return {
        result,
        items,
        secrets: items.map((item) => vault.reveal(item.id)),
      };
    }, exported);
    assert.deepEqual(imported.result, { imported: 2, updated: 0, skipped: 0 });
    assert.equal(imported.items.length, 2);
    assert.deepEqual(imported.secrets.sort(), ['pass"word', 'secret'].sort());

    const updated = await app.evaluate((_electron) => {
      const vault = globalThis.__cerberusTest.passwordVault;
      const result = vault.importCsv(
        'name,url,username,password\r\nexample.com,https://example.com/,user,new-secret\r\n',
      );
      const item = vault.list().find((entry) => entry.site === 'example.com');
      return { result, secret: vault.reveal(item.id) };
    });
    assert.deepEqual(updated.result, { imported: 0, updated: 1, skipped: 0 });
    assert.equal(updated.secret, 'new-secret');

    await app.evaluate(async (_electron, { id }) => {
      await globalThis.__cerberusTest.openProfile(id);
    }, { id: profile.id });
    const browser = await waitFor(
      () => app.windows().find((win) => win.url().includes('chrome/index.html')),
      20000,
      'окно профиля',
    );
    await browser.waitForSelector('#addressInput');
    await app.evaluate((_electron, { id }) => {
      const controller = globalThis.__cerberusTest
        .getControllers()
        .find((item) => item.profile.id === id);
      controller.openPanel('passwords');
    }, { id: profile.id });
    await browser.waitForSelector('#page:not(.hidden)');
    const importVisible = await browser.locator('button:has-text("Импорт CSV")').count();
    const exportVisible = await browser.locator('button:has-text("Экспорт CSV")').count();
    assert.equal(importVisible, 1, 'кнопка импорта видна');
    assert.equal(exportVisible, 1, 'кнопка экспорта видна');
    assert.equal(
      await browser.locator('.password-row').count(),
      2,
      'две записи в списке паролей',
    );

    await browser.click('button:has-text("Добавить пароль")');
    await browser.waitForSelector('.modal');
    await browser.click('.modal button:has-text("Сгенерировать")');
    const generated = await browser.evaluate(() => {
      const input = document.querySelector('.modal input[autocomplete="new-password"]');
      return { value: input.value, type: input.type };
    });
    assert.ok(generated.value.length >= 16, 'сгенерированный пароль длинный');
    assert.equal(generated.type, 'text', 'сгенерированный пароль показан');
    assert.match(generated.value, /[a-z]/, 'есть строчная буква');
    assert.match(generated.value, /[A-Z]/, 'есть заглавная буква');
    assert.match(generated.value, /[0-9]/, 'есть цифра');
    assert.match(generated.value, /[^A-Za-z0-9]/, 'есть символ');
    await browser.click('.modal .password-field-row .icon-button');
    assert.equal(
      await browser.evaluate(
        () => document.querySelector('.modal input[autocomplete="new-password"]').type,
      ),
      'password',
      'пароль скрывается',
    );
    await browser.click('.modal .password-field-row .icon-button');
    assert.equal(
      await browser.evaluate(
        () => document.querySelector('.modal input[autocomplete="new-password"]').type,
      ),
      'text',
      'пароль снова показан',
    );
    await browser.fill('.modal input[placeholder="example.com"]', 'generated.example');
    await browser.fill('.modal input[autocomplete="off"]', 'generated-user');
    await browser.click('.modal button:has-text("Сохранить")');
    await waitFor(
      () => browser.locator('.password-row').count().then((count) => count === 3),
      10000,
      'сгенерированный пароль сохранён',
    );

    assert.equal(
      await browser.locator('.password-badge.weak').count(),
      2,
      'слабые пароли отмечены',
    );
    const generatedRow = browser.locator('.password-row').filter({ hasText: 'generated.example' });
    assert.equal(
      await generatedRow.locator('.password-badge.weak').count(),
      0,
      'сгенерированный пароль не отмечен слабым',
    );

    await browser.click('button:has-text("Добавить пароль")');
    await browser.waitForSelector('.modal');
    await browser.fill('.modal input[placeholder="example.com"]', 'duplicate.example');
    await browser.fill('.modal input[autocomplete="off"]', 'dup-user');
    await browser.fill('.modal input[autocomplete="new-password"]', generated.value);
    await browser.click('.modal button:has-text("Сохранить")');
    await waitFor(
      () => browser.locator('.password-row').count().then((count) => count === 4),
      10000,
      'повторяющийся пароль сохранён',
    );
    assert.equal(
      await browser.locator('.password-badge.reused').count(),
      2,
      'повторяющийся пароль отмечен у обеих записей',
    );

    console.log('PASSWORDS TEST PASSED');
    await app.evaluate((_electron) => globalThis.__cerberusTest.requestQuit({ skipDownloads: true }));
    await delay(2000);
    await app.close().catch(() => {});
    app = null;
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error('PASSWORDS TEST FAILED', error);
  process.exitCode = 1;
});
