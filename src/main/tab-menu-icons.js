'use strict';

const path = require('node:path');
const { nativeImage, nativeTheme } = require('electron');

const ICON_DIR = path.join(__dirname, 'menu-icons');
const cache = new Map();

function loadIcon(theme, name) {
  // createFromPath automatically attaches the neighbouring @2x representation.
  const icon = nativeImage.createFromPath(path.join(ICON_DIR, theme, `${name}.png`));
  return icon.isEmpty() ? null : icon;
}

function tabMenuIcon(name) {
  const preferred = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  const fallback = preferred === 'dark' ? 'light' : 'dark';
  const key = `${preferred}/${name}`;
  if (cache.has(key)) {
    return cache.get(key);
  }
  const icon = loadIcon(preferred, name) || loadIcon(fallback, name);
  cache.set(key, icon);
  return icon;
}

module.exports = { tabMenuIcon };
