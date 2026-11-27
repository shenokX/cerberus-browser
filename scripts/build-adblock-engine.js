'use strict';

// Собирает офлайн-движок блокировки из официальных списков Ghostery Adblocker.
// Запуск: node scripts/build-adblock-engine.js
// Результат: src/main/adblock-assets/engine.bin (сериализованный FiltersEngine).
// Скрипт не запускается во время работы браузера; сеть нужна только при сборке.
// Все данные скачиваются с неизменяемого коммита Ghostery Adblocker, а не с master.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { FiltersEngine } = require('@ghostery/adblocker');

const ASSETS_REVISION = '6f0610bf5eec1f31c4975ce0e707cdf47023e5b5';
const ASSETS_BASE =
  `https://raw.githubusercontent.com/ghostery/adblocker/${ASSETS_REVISION}` +
  '/packages/adblocker/assets';

// Порядок совпадает с adsAndTrackingLists из @ghostery/adblocker 2.20.3.
const LIST_FILES = [
  'easylist/easylist.txt',
  'peter-lowe/serverlist.txt',
  'ublock-origin/badware.txt',
  'ublock-origin/filters-2020.txt',
  'ublock-origin/filters-2021.txt',
  'ublock-origin/filters-2022.txt',
  'ublock-origin/filters-2023.txt',
  'ublock-origin/filters-2024.txt',
  'ublock-origin/filters.txt',
  'ublock-origin/quick-fixes.txt',
  'ublock-origin/resource-abuse.txt',
  'ublock-origin/unbreak.txt',
  'easylist/easyprivacy.txt',
  'ublock-origin/privacy.txt',
];

// fetchResources() из библиотеки использует этот же файл, но с изменяемой
// ссылкой master. Здесь он загружается с закреплённого коммита.
const RESOURCES_FILE = 'ublock-origin/resources.json';

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'src', 'main', 'adblock-assets', 'engine.bin');

async function fetchPinned(assetPath) {
  const url = `${ASSETS_BASE}/${assetPath}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Не удалось загрузить ${url}: ${response.status} ${response.statusText}`);
  }
  return { assetPath, url, text: await response.text() };
}

async function main() {
  process.stdout.write(
    `Загрузка ${LIST_FILES.length} списков и resources.json ` +
      `с Ghostery Adblocker ${ASSETS_REVISION}...\n`,
  );

  const lists = await Promise.all(LIST_FILES.map(fetchPinned));
  const resources = await fetchPinned(RESOURCES_FILE);

  const engine = FiltersEngine.parse(
    lists.map((list) => list.text).join('\n'),
    { enableCompression: true },
  );
  engine.updateResources(resources.text, String(resources.text.length));

  const serialized = engine.serialize();
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, serialized);

  const { networkFilters, cosmeticFilters } = engine.getFilters();
  const sha256 = crypto.createHash('sha256').update(serialized).digest('hex');

  process.stdout.write(
    `Готово: ${path.relative(root, output)}\n` +
      `Ревизия данных: ${ASSETS_REVISION}\n` +
      `Размер: ${serialized.length} байт\n` +
      `SHA-256: ${sha256}\n` +
      `Сетевых правил: ${networkFilters.length}\n` +
      `Косметических правил: ${cosmeticFilters.length}\n`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
