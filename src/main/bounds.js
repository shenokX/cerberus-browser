'use strict';

const { screen } = require('electron');

function intersects(display, bounds) {
  const left = Math.max(display.workArea.x, bounds.x);
  const top = Math.max(display.workArea.y, bounds.y);
  const right = Math.min(
    display.workArea.x + display.workArea.width,
    bounds.x + bounds.width,
  );
  const bottom = Math.min(
    display.workArea.y + display.workArea.height,
    bounds.y + bounds.height,
  );
  return right - left >= 120 && bottom - top >= 80;
}

function clampWindowBounds(bounds, defaults = { width: 1280, height: 820 }) {
  const width = Math.max(900, Math.min(4096, Number(bounds?.width) || defaults.width));
  const height = Math.max(600, Math.min(3000, Number(bounds?.height) || defaults.height));
  const candidate = {
    width,
    height,
    x: Number.isFinite(bounds?.x) ? bounds.x : undefined,
    y: Number.isFinite(bounds?.y) ? bounds.y : undefined,
  };
  const displays = screen.getAllDisplays();
  if (
    Number.isFinite(candidate.x) &&
    Number.isFinite(candidate.y) &&
    displays.some((display) => intersects(display, candidate))
  ) {
    return candidate;
  }
  const primary = screen.getPrimaryDisplay().workArea;
  return {
    width: Math.min(width, primary.width - 40),
    height: Math.min(height, primary.height - 40),
    x: primary.x + Math.round((primary.width - Math.min(width, primary.width - 40)) / 2),
    y: primary.y + Math.round((primary.height - Math.min(height, primary.height - 40)) / 2),
  };
}

module.exports = {
  clampWindowBounds,
};
