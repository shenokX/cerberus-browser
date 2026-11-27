'use strict';

const { nativeTheme } = require('electron');

const appearance = require('../shared/appearance');
const bundle = require('../shared/tokens.json');

const COLOR_KEYS = Object.keys(bundle.colors.light);

const DERIVED_TOKENS = {
  titlebar: 'chrome-bg',
  toolbar: 'surface',
  'toolbar-text': 'text',
  field: 'surface',
  'field-text': 'text',
  tab: 'surface-2',
  'tab-active': 'surface',
  'tab-text': 'text',
  hover: 'surface-3',
  selection: 'accent-soft',
};

function deriveAliases(tokens, force) {
  for (const [key, source] of Object.entries(DERIVED_TOKENS)) {
    if (force || tokens[key] === undefined) {
      tokens[key] = tokens[source];
    }
  }
  return tokens;
}

function baseTokens(dark) {
  return {
    ...bundle.shared,
    ...bundle.colors[dark ? 'dark' : 'light'],
  };
}

function paletteTokens(id, dark) {
  const palette = appearance.curatedPalette(id);
  const overrides = dark ? palette.dark : palette.light;
  const tokens = {
    ...baseTokens(dark),
    ...overrides,
  };
  for (const [key, source] of Object.entries(DERIVED_TOKENS)) {
    if (overrides[key] === undefined) {
      tokens[key] = tokens[source];
    }
  }
  return tokens;
}

function finalizeTokens(tokens) {
  const result = { ...tokens };
  result.titlebar = result.titlebar || result['chrome-bg'];
  result.toolbar = result.toolbar || result.surface;
  result['toolbar-text'] = result['toolbar-text'] || result.text;
  result.field = result.field || result.surface;
  result['field-text'] = result['field-text'] || result.text;
  result.tab = result.tab || result['surface-2'];
  result['tab-active'] = result['tab-active'] || result.surface;
  result['tab-text'] = result['tab-text'] || result.text;
  result.hover = result.hover || result['surface-3'];
  result.selection = result.selection || result['accent-soft'];
  return result;
}

function tokensToPalette(tokens) {
  return {
    background: tokens.bg,
    chrome: tokens['chrome-bg'],
    toolbar: tokens.toolbar || tokens.surface,
    tab: tokens.tab || tokens['surface-2'],
    tabActive: tokens['tab-active'] || tokens.surface,
    content: tokens.bg,
    titleBar: tokens.titlebar || tokens['chrome-bg'],
    symbol: tokens.text,
    border: tokens.border,
    text: tokens.text,
    muted: tokens.muted,
    accent: tokens.accent,
  };
}

function isDark(theme, systemDark) {
  if (theme === 'dark') {
    return true;
  }
  if (theme === 'light') {
    return false;
  }
  if (typeof systemDark === 'boolean') {
    return systemDark;
  }
  return nativeTheme.shouldUseDarkColors;
}

function getThemePalette(theme) {
  return tokensToPalette(paletteTokens('cerberus', isDark(theme)));
}

function applyThemeSource(theme) {
  nativeTheme.themeSource = ['light', 'dark'].includes(theme) ? theme : 'system';
}

function palettes() {
  return appearance.CURATED_PALETTES.map((item) => ({
    id: item.id,
    label: item.label,
    description: item.description,
    swatches: [...item.swatches],
    light: paletteTokens(item.id, false),
    dark: paletteTokens(item.id, true),
  }));
}

module.exports = {
  COLOR_KEYS,
  applyThemeSource,
  baseTokens,
  bundle,
  deriveAliases,
  finalizeTokens,
  getThemePalette,
  isDark,
  paletteTokens,
  palettes,
  tokensToPalette,
};
