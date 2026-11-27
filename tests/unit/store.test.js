'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  AppStore,
  BookmarkStore,
  HistoryStore,
  ProfileStore,
  SessionStore,
} = require('../../src/main/store');
const { profileDir, profileFile } = require('../../src/main/paths');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-unit-'));
}

test('AppStore применяет значения по умолчанию и проверяет настройки', () => {
  const dir = tempDir();
  const store = new AppStore(dir);
  assert.equal(store.settings.theme, 'system');
  assert.equal(store.settings.searchEngine, 'duckduckgo');

  store.update({ theme: 'тёмная', searchEngine: 'неизвестная' });
  assert.equal(store.settings.theme, 'system');
  assert.equal(store.settings.searchEngine, 'duckduckgo');

  store.update({ theme: 'dark', searchEngine: 'yandex' });
  const reloaded = new AppStore(dir);
  assert.equal(reloaded.settings.theme, 'dark');
  assert.equal(reloaded.settings.searchEngine, 'yandex');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ProfileStore создаёт, изменяет и сохраняет профиль', () => {
  const dir = tempDir();
  const store = new ProfileStore(dir);
  const profile = store.create({ name: '  Работа  ', color: 'ocean', icon: 'briefcase' });
  assert.equal(profile.name, 'Работа');
  assert.equal(profile.color, 'cyan');
  assert.equal(profile.icon, 'work');
  assert.equal(profile.permissions.camera, 'ask');
  assert.equal(profile.fireproofPromptDismissed, false);
  assert.equal(fs.existsSync(profileDir(dir, profile.id)), true);

  const reloaded = new ProfileStore(dir);
  assert.equal(reloaded.list().length, 1);
  assert.equal(reloaded.get(profile.id).name, 'Работа');

  const updated = reloaded.update(profile.id, {
    name: 'Личное',
    color: 'violet',
    permissions: { camera: 'allow', microphone: 'block', unknown: 'allow' },
    fireproofPromptDismissed: true,
  });
  assert.equal(updated.name, 'Личное');
  assert.equal(updated.color, 'violet');
  assert.equal(updated.permissions.camera, 'allow');
  assert.equal(updated.permissions.microphone, 'block');
  assert.equal('unknown' in updated.permissions, false);
  assert.equal(updated.fireproofPromptDismissed, true);
  assert.equal(new ProfileStore(dir).get(profile.id).fireproofPromptDismissed, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ProfileStore проверяет название, цвет, иконку и дубли', () => {
  const dir = tempDir();
  const store = new ProfileStore(dir);
  assert.throws(() => store.create({ name: '   ' }), /Введите название/);
  assert.throws(() => store.create({ name: 'а'.repeat(41) }), /длиннее 40/);
  store.create({ name: 'Работа' });
  assert.throws(() => store.create({ name: 'работа' }), /уже существует/);

  const profile = store.list()[0];
  assert.throws(() => store.update(profile.id, { color: 'неизвестный' }), /Неизвестный цвет/);
  assert.throws(() => store.update(profile.id, { icon: 'неизвестная' }), /Неизвестная иконка/);

  const fallback = store.create({ name: 'Без оформления', color: 'нет', icon: 'нет' });
  assert.equal(fallback.color, 'yellow');
  assert.equal(fallback.icon, 'personal');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ProfileStore удаляет профиль через каталог trash', () => {
  const dir = tempDir();
  const store = new ProfileStore(dir);
  const profile = store.create({ name: 'Временный' });
  store.remove(profile.id);
  assert.equal(store.list().length, 0);
  assert.equal(fs.existsSync(profileDir(dir, profile.id)), false);
  const trash = fs.readdirSync(path.join(dir, 'trash'));
  assert.ok(trash.some((entry) => entry.startsWith(profile.id)));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('SessionStore сохраняет состояние и копию восстановления', () => {
  const dir = tempDir();
  const profile = new ProfileStore(dir).create({ name: 'Сессия' });
  const store = new SessionStore(dir, profile.id);
  assert.equal(store.data.cleanExit, true);
  assert.deepEqual(store.data.windows, []);

  store.data.windows = [{ id: 'w1', tabs: [{ url: 'https://example.com' }] }];
  store.saveNow(false);
  const reloaded = new SessionStore(dir, profile.id);
  assert.equal(reloaded.data.cleanExit, false);
  assert.equal(reloaded.data.windows.length, 1);

  const recovery = reloaded.saveRecoveryCopy();
  assert.equal(fs.existsSync(recovery), true);

  reloaded.reset();
  assert.equal(reloaded.data.cleanExit, true);
  assert.deepEqual(reloaded.data.windows, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('SessionStore отложенная запись сбрасывается вручную', () => {
  const dir = tempDir();
  const profile = new ProfileStore(dir).create({ name: 'Отложенная' });
  const store = new SessionStore(dir, profile.id);
  store.data.windows = [{ id: 'w2' }];
  store.scheduleSave(true);
  store.flush(true);
  const filePath = profileFile(dir, profile.id, 'session.json');
  const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.equal(saved.windows[0].id, 'w2');
  assert.equal(saved.cleanExit, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('HistoryStore фильтрует схемы, объединяет повторы и ищет по тексту', () => {
  const dir = tempDir();
  const profile = new ProfileStore(dir).create({ name: 'История' });
  const store = new HistoryStore(dir, profile.id);
  assert.equal(store.add({ url: 'javascript:alert(1)' }), null);
  assert.equal(store.add({ url: 'cerberus://newtab/' }), null);
  assert.equal(store.add({ url: 'kedr://newtab/' }), null);

  store.add({ url: 'https://example.com', title: 'Первый' });
  store.add({ url: 'https://example.com', title: 'Обновлённый' });
  assert.equal(store.data.entries.length, 1);
  assert.equal(store.data.entries[0].title, 'Обновлённый');

  store.add({ url: 'https://cerberus.example/', title: 'Цербер' });
  assert.equal(store.list('цербер').length, 1);
  assert.equal(store.list('example').length, 2);
  assert.equal(store.recent(1).length, 1);

  store.remove(store.data.entries[0].id);
  assert.equal(store.data.entries.length, 1);
  store.clear();
  assert.equal(store.data.entries.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('BookmarkStore хранит быстрые ссылки отдельно от закладок', () => {
  const dir = tempDir();
  const profile = new ProfileStore(dir).create({ name: 'Быстрый доступ' });
  const store = new BookmarkStore(dir, profile.id);
  const first = store.add('https://example.com/one', 'Первый');
  const second = store.add('https://example.com/two', 'Второй');
  assert.deepEqual(store.listShortcuts(), []);

  const shortcut = store.addShortcut(second.id);
  assert.equal(shortcut.bookmarkId, second.id);
  assert.equal(shortcut.url, 'https://example.com/two');
  assert.equal(shortcut.title, 'Второй');
  assert.equal(store.listShortcuts().length, 1);
  assert.equal(store.addShortcut(second.id).id, shortcut.id);

  store.update(second.id, { title: 'Второй обновлённый' });
  assert.equal(store.listShortcuts()[0].title, 'Второй обновлённый');

  store.updateShortcut(shortcut.id, { title: '  Короткое имя  ' });
  assert.equal(store.listShortcuts()[0].title, 'Короткое имя');
  store.update(second.id, { title: 'Второй снова изменён' });
  assert.equal(store.listShortcuts()[0].title, 'Короткое имя');
  assert.throws(() => store.updateShortcut('нет', { title: 'x' }), /не найдена/);

  const reloaded = new BookmarkStore(dir, profile.id);
  assert.equal(reloaded.listShortcuts().length, 1);
  assert.equal(reloaded.listShortcuts()[0].title, 'Короткое имя');
  assert.equal(reloaded.list().length, 2);

  reloaded.removeShortcut(shortcut.id);
  assert.equal(reloaded.listShortcuts().length, 0);
  assert.equal(reloaded.list().length, 2);

  const again = reloaded.addShortcut(first.id);
  reloaded.remove(first.id);
  assert.equal(reloaded.listShortcuts().length, 0);
  assert.equal(again.bookmarkId, first.id);
  assert.throws(() => reloaded.addShortcut('нет'), /не найдена/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('BookmarkStore читает прежний bookmarks.json без списка быстрых ссылок', () => {
  const dir = tempDir();
  const profile = new ProfileStore(dir).create({ name: 'Совместимость' });
  const filePath = profileFile(dir, profile.id, 'bookmarks.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    JSON.stringify({
      schemaVersion: 1,
      items: [
        { id: 'old-bookmark', url: 'https://old.example/', title: 'Старая', createdAt: '2025-01-01T00:00:00.000Z' },
      ],
    }),
    'utf8',
  );

  const store = new BookmarkStore(dir, profile.id);
  assert.equal(store.list().length, 1);
  assert.deepEqual(store.listShortcuts(), []);
  store.addShortcut('old-bookmark');
  assert.equal(store.listShortcuts().length, 1);

  const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.equal(saved.items.length, 1);
  assert.equal(saved.shortcuts.length, 1);
  assert.equal(saved.shortcuts[0].bookmarkId, 'old-bookmark');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('BookmarkStore добавляет, изменяет и удаляет закладки', () => {
  const dir = tempDir();
  const profile = new ProfileStore(dir).create({ name: 'Закладки' });
  const store = new BookmarkStore(dir, profile.id);
  assert.throws(() => store.add('javascript:alert(1)'), /нельзя добавить/);

  const first = store.add('https://example.com', 'Пример');
  const duplicate = store.add('https://example.com', 'Другой заголовок');
  assert.equal(duplicate.id, first.id);
  assert.equal(store.list().length, 1);
  assert.equal(store.isBookmarked('https://example.com'), true);

  store.update(first.id, { title: '  Новый заголовок  ' });
  assert.equal(store.list()[0].title, 'Новый заголовок');
  assert.throws(() => store.update('нет', { title: 'x' }), /не найдена/);

  store.remove(first.id);
  assert.equal(store.list().length, 0);
  assert.equal(store.isBookmarked('https://example.com'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
