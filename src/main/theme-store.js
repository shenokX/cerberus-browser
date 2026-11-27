'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const appearance = require('../shared/appearance');
const { readJson, writeJson } = require('./atomic');
const {
  baseTokens,
  bundle,
  COLOR_KEYS,
  deriveAliases,
  finalizeTokens,
  isDark,
  paletteTokens,
  palettes,
} = require('./theme');

const THEME_ID_PATTERN = /^[a-z0-9-]{1,48}$/;
const SHADOW_PATTERN = /^[0-9a-zA-Z#(),.%\s-]{1,160}$/;
let themesDir = null;
let iconsDir = null;

function init(dir) {
  themesDir = path.join(dir, 'themes');
  iconsDir = path.join(dir, 'icons');
  fs.mkdirSync(themesDir, { recursive: true });
  fs.mkdirSync(iconsDir, { recursive: true });
}

function ensureDir(dir) {
  if (!dir) {
    throw new Error('Хранилище оформления ещё не готово');
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function ensureThemesDir() {
  return ensureDir(themesDir);
}

function ensureIconsDir() {
  return ensureDir(iconsDir);
}

function normalizeId(value, fallback) {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (THEME_ID_PATTERN.test(raw)) {
    return raw;
  }
  if (fallback) {
    return fallback;
  }
  return `custom-${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeColors(input, base, strict, label) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const result = {};
  for (const key of COLOR_KEYS) {
    const value = source[key];
    if (value === undefined) {
      result[key] = base[key];
      continue;
    }
    if (typeof value !== 'string') {
      if (strict) {
        throw new Error(`Значение «${label} ${key}» должно быть строкой`);
      }
      result[key] = base[key];
      continue;
    }
    const text = value.trim();
    if (key === 'shadow') {
      if (!SHADOW_PATTERN.test(text)) {
        if (strict) {
          throw new Error(`Тень «${label}» записана неверно`);
        }
        result[key] = base[key];
      } else {
        result[key] = text;
      }
      continue;
    }
    if (!/^#[0-9a-f]{6}$/i.test(text)) {
      if (strict) {
        throw new Error(`Цвет «${label} ${key}» должен быть в виде #RRGGBB`);
      }
      result[key] = base[key];
      continue;
    }
    result[key] = text.toLowerCase();
  }
  return result;
}

function normalizeTheme(raw, fallbackId, options) {
  const settings = options || {};
  const strict = settings.strict !== false;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Файл палитры должен содержать объект JSON');
  }
  if (raw.schemaVersion !== undefined && ![1, 2].includes(raw.schemaVersion)) {
    throw new Error('Неизвестная версия схемы палитры');
  }
  const name = String(raw.name || 'Своя палитра')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  const isSingle = raw.schemaVersion === 2 || raw.tokens !== undefined;
  if (isSingle) {
    if (!raw.tokens || typeof raw.tokens !== 'object' || Array.isArray(raw.tokens)) {
      throw new Error('В палитре нет набора цветов tokens');
    }
    const dark = raw.dark === true;
    return {
      schemaVersion: 2,
      id: normalizeId(raw.id, fallbackId),
      name: name || 'Своя палитра',
      base: appearance.isBuiltinPalette(raw.base) ? raw.base : null,
      dark,
      tokens: normalizeColors(raw.tokens, baseTokens(dark), strict, 'палитра'),
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  }
  const light = raw.light;
  const dark = raw.dark;
  if (
    (!light || typeof light !== 'object' || Array.isArray(light)) &&
    (!dark || typeof dark !== 'object' || Array.isArray(dark))
  ) {
    throw new Error('В палитре нет наборов light и dark');
  }
  return {
    schemaVersion: 1,
    id: normalizeId(raw.id, fallbackId),
    name: name || 'Своя палитра',
    light: normalizeColors(light, baseTokens(false), strict, 'светлая палитра'),
    dark: normalizeColors(dark, baseTokens(true), strict, 'тёмная палитра'),
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

function list() {
  if (!themesDir) {
    return [];
  }
  let entries = [];
  try {
    entries = fs.readdirSync(themesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const themes = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) {
      continue;
    }
    const file = path.join(themesDir, entry.name);
    const raw = readJson(file, null);
    try {
      const theme = normalizeTheme(raw, path.basename(entry.name, '.json'), {
        strict: false,
      });
      themes.push(theme);
    } catch {
      // Повреждённый файл палитры пропускаем: он не должен ломать интерфейс.
    }
  }
  return themes.sort((left, right) => left.name.localeCompare(right.name, 'ru'));
}

function get(id) {
  const normalized = String(id || '').trim();
  if (!THEME_ID_PATTERN.test(normalized)) {
    return null;
  }
  return list().find((theme) => theme.id === normalized) || null;
}

function save(raw) {
  const dir = ensureThemesDir();
  const incoming = { ...raw };
  if (!incoming.id) {
    const existing = new Set(list().map((theme) => theme.id));
    const base = normalizeId(incoming.name, 'custom');
    let id = base;
    let suffix = 2;
    while (existing.has(id)) {
      id = `${base.slice(0, 40)}-${suffix}`;
      suffix += 1;
    }
    incoming.id = id;
  }
  const theme = normalizeTheme(incoming, null, { strict: true });
  theme.updatedAt = new Date().toISOString();
  writeJson(path.join(dir, `${theme.id}.json`), theme);
  return theme;
}

function remove(id) {
  const dir = ensureThemesDir();
  const normalized = String(id || '').trim();
  if (!THEME_ID_PATTERN.test(normalized)) {
    throw new Error('Неизвестная палитра');
  }
  const file = path.join(dir, `${normalized}.json`);
  if (fs.existsSync(file)) {
    fs.rmSync(file, { force: true });
  }
  return true;
}

function importFile(filePath) {
  const raw = readJson(filePath, null);
  if (!raw) {
    throw new Error('Не удалось прочитать файл палитры');
  }
  const existing = new Set(list().map((theme) => theme.id));
  const baseId = normalizeId(raw.id || raw.name, 'custom');
  let id = baseId;
  let suffix = 2;
  while (existing.has(id)) {
    id = `${baseId.slice(0, 40)}-${suffix}`;
    suffix += 1;
  }
  return save({ ...raw, id });
}

function exportFile(id, filePath) {
  const theme = get(id);
  if (!theme) {
    throw new Error('Палитра не найдена');
  }
  const payload = theme.schemaVersion === 2
    ? {
        schemaVersion: 2,
        id: theme.id,
        name: theme.name,
        base: theme.base,
        dark: theme.dark,
        tokens: theme.tokens,
        updatedAt: theme.updatedAt,
      }
    : {
        schemaVersion: 1,
        id: theme.id,
        name: theme.name,
        light: theme.light,
        dark: theme.dark,
        updatedAt: theme.updatedAt,
      };
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return filePath;
}

function themeTokens(theme, dark) {
  if (!theme) {
    return null;
  }
  if (theme.schemaVersion === 2) {
    return theme.tokens;
  }
  return dark ? theme.dark : theme.light;
}

function activePaletteId(settings) {
  const value = String(settings.palette || settings.customTheme || '').trim();
  if (appearance.isBuiltinPalette(value)) {
    return value;
  }
  if (THEME_ID_PATTERN.test(value) && get(value)) {
    return value;
  }
  return appearance.paletteForAccent(settings.accent);
}

function tokensFor(settings, dark) {
  const paletteId = activePaletteId(settings);
  if (appearance.isBuiltinPalette(paletteId)) {
    return finalizeTokens(paletteTokens(paletteId, dark));
  }
  let tokens = baseTokens(dark);
  const theme = get(paletteId);
  const custom = themeTokens(theme, dark);
  if (custom) {
    const baseId = theme && appearance.isBuiltinPalette(theme.base) ? theme.base : null;
    tokens = baseId ? paletteTokens(baseId, dark) : tokens;
    tokens = { ...tokens, ...custom };
    if (!theme || theme.schemaVersion === 1) {
      deriveAliases(tokens, true);
    }
  } else {
    tokens = paletteTokens(appearance.paletteForAccent(settings.accent), dark);
  }
  return finalizeTokens(tokens);
}

function effectiveDark(settings, systemDark) {
  const paletteId = activePaletteId(settings);
  if (!appearance.isBuiltinPalette(paletteId)) {
    const theme = get(paletteId);
    if (theme && theme.schemaVersion === 2) {
      return theme.dark === true;
    }
  }
  return isDark(settings.theme, systemDark);
}

function active(settings) {
  const paletteId = activePaletteId(settings);
  return appearance.isBuiltinPalette(paletteId) ? null : get(paletteId);
}

function baseThemes() {
  return {
    light: baseTokens(false),
    dark: baseTokens(true),
  };
}

function iconPackFile(id) {
  return path.join(ensureIconsDir(), `${id}.json`);
}

function listIconPacks() {
  const packs = appearance.ICON_PACKS.map((item) => ({
    id: item.id,
    label: item.label,
    description: item.description,
    builtin: true,
    base: item.id,
    overridesCount: 0,
  }));
  if (!iconsDir) {
    return packs;
  }
  let entries = [];
  try {
    entries = fs.readdirSync(iconsDir, { withFileTypes: true });
  } catch {
    return packs;
  }
  const custom = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) {
      continue;
    }
    const raw = readJson(path.join(iconsDir, entry.name), null);
    try {
      const pack = appearance.normalizeIconPack(
        raw,
        path.basename(entry.name, '.json'),
        { strict: false },
      );
      custom.push({
        id: pack.id,
        label: pack.name,
        description: 'Свой набор с частичными переопределениями.',
        builtin: false,
        base: pack.base,
        overridesCount: Object.keys(pack.overrides).length,
      });
    } catch {
      // Повреждённый набор иконок пропускаем.
    }
  }
  return packs.concat(custom.sort((left, right) => left.label.localeCompare(right.label, 'ru')));
}

function getIconPack(id) {
  const normalized = String(id || '').trim();
  if (!THEME_ID_PATTERN.test(normalized) || appearance.isBuiltinIconPack(normalized)) {
    return null;
  }
  const raw = readJson(path.join(ensureIconsDir(), `${normalized}.json`), null);
  if (!raw) {
    return null;
  }
  return appearance.normalizeIconPack(raw, normalized, { strict: false });
}

function activeIconPack(settings) {
  const id = appearance.normalizeIconPackId(settings.iconPack);
  if (appearance.isBuiltinIconPack(id)) {
    return { id, base: id, overrides: {} };
  }
  const pack = getIconPack(id);
  if (pack) {
    return { id: pack.id, base: pack.base, overrides: pack.overrides };
  }
  return { id: 'line', base: 'line', overrides: {} };
}

function saveIconPack(raw) {
  const dir = ensureIconsDir();
  const existing = new Set(listIconPacks().filter((item) => !item.builtin).map((item) => item.id));
  const incoming = { ...raw };
  if (!incoming.id) {
    const base = normalizeId(incoming.name, 'custom-icons');
    let id = base;
    let suffix = 2;
    while (existing.has(id) || appearance.isBuiltinIconPack(id)) {
      id = `${base.slice(0, 40)}-${suffix}`;
      suffix += 1;
    }
    incoming.id = id;
  }
  const pack = appearance.normalizeIconPack(incoming, null, { strict: true });
  pack.updatedAt = new Date().toISOString();
  writeJson(path.join(dir, `${pack.id}.json`), pack);
  return pack;
}

function removeIconPack(id) {
  const normalized = String(id || '').trim();
  if (!THEME_ID_PATTERN.test(normalized) || appearance.isBuiltinIconPack(normalized)) {
    throw new Error('Неизвестный набор иконок');
  }
  const file = path.join(ensureIconsDir(), `${normalized}.json`);
  if (fs.existsSync(file)) {
    fs.rmSync(file, { force: true });
  }
  return true;
}

function importIconPack(filePath) {
  const raw = readJson(filePath, null);
  if (!raw) {
    throw new Error('Не удалось прочитать файл набора иконок');
  }
  const existing = new Set(
    listIconPacks()
      .filter((item) => !item.builtin)
      .map((item) => item.id),
  );
  const baseId = normalizeId(raw.id || raw.name, 'custom-icons');
  let id = baseId;
  let suffix = 2;
  while (existing.has(id) || appearance.isBuiltinIconPack(id)) {
    id = `${baseId.slice(0, 40)}-${suffix}`;
    suffix += 1;
  }
  return saveIconPack({ ...raw, id });
}

function iconPackForExport(id) {
  const normalized = String(id || '').trim();
  if (!THEME_ID_PATTERN.test(normalized)) {
    return null;
  }
  if (appearance.isBuiltinIconPack(normalized)) {
    const builtin = appearance.ICON_PACKS.find((item) => item.id === normalized);
    return {
      schemaVersion: 1,
      id: builtin.id,
      name: builtin.label,
      base: builtin.id,
      overrides: {},
    };
  }
  return getIconPack(normalized);
}

function exportIconPack(id, filePath) {
  const pack = iconPackForExport(id);
  if (!pack) {
    throw new Error('Набор иконок не найден');
  }
  fs.writeFileSync(
    filePath,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id: pack.id,
        name: pack.name,
        base: pack.base,
        overrides: pack.overrides,
        updatedAt: pack.updatedAt,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  return filePath;
}

module.exports = {
  COLOR_KEYS,
  active,
  activeIconPack,
  activePaletteId,
  baseThemes,
  effectiveDark,
  exportFile,
  exportIconPack,
  get,
  getIconPack,
  iconPackForExport,
  importFile,
  importIconPack,
  init,
  list,
  listIconPacks,
  normalizeTheme,
  palettes,
  remove,
  removeIconPack,
  save,
  saveIconPack,
  tokensFor,
};
