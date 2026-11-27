'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const appearance = require('../../src/shared/appearance');
const themeStore = require('../../src/main/theme-store');
const Icons = require('../../src/renderer/shared/icons');
const { AppStore } = require('../../src/main/store');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cerberus-appearance-'));
}

const CORE_COLOR_KEYS = [
  'bg',
  'surface',
  'surface-2',
  'surface-3',
  'border',
  'text',
  'muted',
  'accent',
  'accent-strong',
  'accent-soft',
  'on-accent',
  'danger',
  'danger-soft',
  'on-danger',
  'warning',
  'success',
  'success-soft',
  'on-success',
  'info',
  'info-soft',
  'on-info',
  'focus',
  'chrome-bg',
];

function luminance(hex) {
  const channels = hex
    .slice(1)
    .match(/../g)
    .map((part) => Number.parseInt(part, 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(left, right) {
  const values = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test('appearance: nine built-in palettes are distinct and complete', () => {
  assert.equal(appearance.CURATED_PALETTES.length, 9);
  const ids = new Set(appearance.CURATED_PALETTES.map((item) => item.id));
  assert.equal(ids.size, 9);
  const backgrounds = new Set();
  for (const palette of appearance.CURATED_PALETTES) {
    assert.ok(palette.light.bg);
    assert.ok(palette.dark.bg);
    assert.notEqual(palette.light.bg, palette.dark.bg);
    assert.match(palette.light.accent, /^#[0-9a-f]{6}$/);
    assert.match(palette.dark['on-accent'], /^#[0-9a-f]{6}$/);
    backgrounds.add(palette.light.bg);
    backgrounds.add(palette.dark.bg);
  }
  assert.equal(backgrounds.size, 18);

  for (const id of ['okean', 'espresso', 'chernila', 'kontrast', 'vino', 'arktika']) {
    const palette = appearance.curatedPalette(id);
    assert.equal(palette.id, id);
    assert.equal(appearance.normalizePaletteId(id), id);
    assert.ok(appearance.isBuiltinPalette(id));
    for (const variant of ['light', 'dark']) {
      const tokens = palette[variant];
      for (const key of CORE_COLOR_KEYS) {
        assert.match(tokens[key], /^#[0-9a-f]{6}$/, `${id} ${variant} ${key}`);
      }
      assert.notEqual(tokens.bg, tokens.surface);
      assert.notEqual(tokens.surface, tokens['surface-2']);
      assert.ok(contrast(tokens.text, tokens.bg) >= 7, `${id} ${variant} text/bg`);
      assert.ok(contrast(tokens.text, tokens.surface) >= 7, `${id} ${variant} text/surface`);
      assert.ok(contrast(tokens.accent, tokens['on-accent']) >= 4.5, `${id} ${variant} accent`);
      assert.ok(contrast(tokens.danger, tokens['on-danger']) >= 4.5, `${id} ${variant} danger`);
    }
  }
});

test('appearance: five icon packs are named by family and Material is the default', () => {
  assert.deepEqual(
    appearance.ICON_PACKS.map((item) => [item.id, item.label]),
    [
      ['line', 'Google Material'],
      ['rounded', 'Lucide'],
      ['tabler', 'Tabler Icons'],
      ['phosphor', 'Phosphor Icons'],
      ['solid', 'Bootstrap Icons'],
    ],
  );
  for (const pack of appearance.ICON_PACKS) {
    assert.ok(pack.description);
    assert.ok(appearance.isBuiltinIconPack(pack.id));
  }
  assert.equal(appearance.normalizeIconPackId(''), 'line');
  assert.equal(appearance.normalizeIconPackId('line'), 'line');
  assert.equal(appearance.normalizeIconPackId('tabler'), 'tabler');
  assert.equal(appearance.normalizeIconPackId('phosphor'), 'phosphor');
  assert.equal(appearance.normalizeIconPackId('solid'), 'solid');
});

test('appearance: старые accent и customTheme переносятся в palette', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'app.json'),
    JSON.stringify({ accent: 'cyan', customTheme: 'my-theme' }),
    'utf8',
  );
  const store = new AppStore(dir);
  assert.equal(store.settings.palette, 'my-theme');
  assert.equal(store.settings.customTheme, 'my-theme');
  assert.equal(store.settings.iconPack, 'line');
  fs.writeFileSync(
    path.join(dir, 'app.json'),
    JSON.stringify({ palette: 'verdant', customTheme: 'old' }),
    'utf8',
  );
  const explicit = new AppStore(dir);
  assert.equal(explicit.settings.palette, 'verdant');
  assert.equal(explicit.settings.customTheme, '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('appearance: недопустимые SVG отклоняются целиком', () => {
  const safe = '<svg viewBox="0 0 16 16"><path d="M2 2h12v12H2z" fill="currentColor"/></svg>';
  assert.match(appearance.sanitizeIconSvg(safe), /^<svg/);
  const bad = [
    '<svg viewBox="0 0 16 16"><script>alert(1)</script></svg>',
    '<svg viewBox="0 0 16 16"><path d="M0 0h16v16" onclick="alert(1)"/></svg>',
    '<svg viewBox="0 0 16 16"><image href="https://example.com/a.png"/></svg>',
    '<svg viewBox="0 0 16 16"><path d="M0 0h16v16" style="fill:red"/></svg>',
    '<svg viewBox="0 0 16 16"><use href="#x"/></svg>',
    '<svg viewBox="0 0 16 16"><path d="M0 0h16v16" fill="url(#x)"/></svg>',
    '<svg viewBox="0 0 999 999"><path d="M0 0h16v16"/></svg>',
  ];
  for (const source of bad) {
    assert.throws(() => appearance.sanitizeIconSvg(source));
  }
});

test('appearance: частичный свой набор отбрасывает опасные значки', () => {
  const pack = appearance.normalizeIconPack(
    {
      name: 'Мой набор',
      base: 'rounded',
      overrides: {
        search: '<svg viewBox="0 0 16 16"><path d="M2 2h12v12H2z"/></svg>',
        bad: '<svg viewBox="0 0 16 16"><script>alert(1)</script></svg>',
      },
    },
    null,
    { strict: false },
  );
  assert.equal(pack.base, 'rounded');
  assert.ok(pack.overrides.search);
  assert.equal(pack.overrides.bad, undefined);
});

test('theme-store: своя палитра сохраняется и применяется поверх основы', () => {
  const dir = tempDir();
  themeStore.init(dir);
  const saved = themeStore.save({
    name: 'Своя',
    base: 'graphite',
    dark: false,
    tokens: { bg: '#123456', accent: '#abcdef' },
  });
  assert.equal(saved.schemaVersion, 2);
  assert.equal(saved.base, 'graphite');
  const tokens = themeStore.tokensFor({ palette: saved.id, theme: 'system', accent: 'auto' }, false);
  assert.equal(tokens.bg, '#123456');
  assert.equal(tokens.accent, '#abcdef');
  assert.equal(tokens.surface, themeStore.palettes().find((item) => item.id === 'graphite').light.surface);
  assert.equal(themeStore.effectiveDark({ palette: saved.id }, true), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('theme-store: старые темы со светлой и тёмной схемами продолжают работать', () => {
  const dir = tempDir();
  themeStore.init(dir);
  const saved = themeStore.save({
    name: 'Старая',
    light: { bg: '#101820', text: '#f4f4f4' },
    dark: { bg: '#081018', text: '#f4f4f4' },
  });
  assert.equal(saved.schemaVersion, 1);
  const dark = themeStore.tokensFor({ palette: saved.id, theme: 'dark', accent: 'auto' }, true);
  assert.equal(dark.bg, '#081018');
  assert.equal(dark.text, '#f4f4f4');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('theme-store: новые палитры применяются в светлой и тёмной схемах', () => {
  const dir = tempDir();
  themeStore.init(dir);
  const ids = themeStore.palettes().map((item) => item.id);
  for (const id of ['okean', 'espresso', 'chernila', 'kontrast', 'vino', 'arktika']) {
    assert.ok(ids.includes(id));
    const palette = appearance.curatedPalette(id);
    const light = themeStore.tokensFor({ palette: id, theme: 'light' }, false);
    const dark = themeStore.tokensFor({ palette: id, theme: 'dark' }, true);
    assert.equal(light.bg, palette.light.bg);
    assert.equal(dark.bg, palette.dark.bg);
    assert.equal(light.titlebar, light['chrome-bg']);
    assert.equal(dark.titlebar, dark['chrome-bg']);
    assert.equal(light.toolbar, light.surface);
    assert.equal(dark.toolbar, dark.surface);
    assert.equal(light['tab-active'], light.surface);
    assert.equal(dark['tab-active'], dark.surface);
    assert.equal(themeStore.effectiveDark({ palette: id, theme: 'light' }, true), false);
    assert.equal(themeStore.effectiveDark({ palette: id, theme: 'dark' }, false), true);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('theme-store: Tabler и Phosphor выбираются, экспортируются и импортируются', () => {
  const dir = tempDir();
  themeStore.init(dir);
  for (const id of ['tabler', 'phosphor']) {
    assert.equal(themeStore.activeIconPack({ iconPack: id }).base, id);
    const file = path.join(dir, `${id}.json`);
    themeStore.exportIconPack(id, file);
    const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(payload.id, id);
    assert.equal(payload.base, id);
    assert.deepEqual(payload.overrides, {});
    const imported = themeStore.importIconPack(file);
    assert.equal(imported.base, id);
    assert.notEqual(imported.id, id);
    assert.deepEqual(imported.overrides, {});
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('theme-store: свои наборы иконок сохраняются и выбираются', () => {
  const dir = tempDir();
  themeStore.init(dir);
  const pack = themeStore.saveIconPack({
    name: 'Мой',
    base: 'solid',
    overrides: {
      search: '<svg viewBox="0 0 16 16"><path d="M2 2h12v12H2z"/></svg>',
    },
  });
  assert.equal(pack.base, 'solid');
  assert.ok(themeStore.getIconPack(pack.id));
  assert.equal(themeStore.activeIconPack({ iconPack: pack.id }).base, 'solid');
  assert.ok(themeStore.listIconPacks().some((item) => item.id === pack.id && !item.builtin));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('theme-store: встроенный набор иконок экспортируется и импортируется как свой', () => {
  const dir = tempDir();
  themeStore.init(dir);
  const file = path.join(dir, 'rounded.json');
  themeStore.exportIconPack('rounded', file);
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(
    {
      schemaVersion: payload.schemaVersion,
      id: payload.id,
      name: payload.name,
      base: payload.base,
      overrides: payload.overrides,
    },
    {
      schemaVersion: 1,
      id: 'rounded',
      name: appearance.ICON_PACKS.find((item) => item.id === 'rounded').label,
      base: 'rounded',
      overrides: {},
    },
  );
  assert.equal(themeStore.getIconPack('rounded'), null);
  const imported = themeStore.importIconPack(file);
  assert.equal(imported.base, 'rounded');
  assert.deepEqual(imported.overrides, {});
  assert.notEqual(imported.id, 'rounded');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('icons: five packs differ, overrides replace an icon and the logo stays unchanged', () => {
  Icons.setScale(1);
  const rendered = [
    ['line', 'fill="currentColor"', false],
    ['rounded', 'stroke="currentColor"', true],
    ['tabler', 'stroke="currentColor"', false],
    ['phosphor', 'fill="currentColor"', false],
    ['solid', 'fill="currentColor"', false],
  ].map(([pack, attribute, hasCircle]) => {
    Icons.setPack(pack, {});
    const markup = Icons.svg('search', 16);
    assert.ok(markup.includes(attribute), pack);
    assert.equal(markup.includes('<circle'), hasCircle, pack);
    assert.ok(!markup.includes('<rect'), pack);
    return markup;
  });
  assert.equal(new Set(rendered).size, 5);

  Icons.setPack('rounded', {
    search:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  });
  assert.ok(Icons.svg('search', 16).includes('<circle'));

  const logo = Icons.svg('logo', 16);
  Icons.setPack('tabler', {});
  assert.equal(Icons.svg('logo', 16), logo);
  Icons.setPack('phosphor', {});
  assert.equal(Icons.svg('logo', 16), logo);
  Icons.setPack('solid', {});
  assert.equal(Icons.svg('logo', 16), logo);
});

test('icons: all icons are covered by five smooth vector packs', () => {
  Icons.setScale(1);
  const names = Object.keys(Icons.icons);
  const viewBoxes = {
    line: '0 0 24 24',
    rounded: '0 0 24 24',
    tabler: '0 0 24 24',
    phosphor: '0 0 256 256',
    solid: '0 0 16 16',
  };
  assert.equal(names.length, 63);
  for (const name of ['search', 'settings', 'close', 'folder', 'puzzle', 'logo']) {
    assert.ok(names.includes(name) || name === 'logo');
  }
  for (const name of names) {
    for (const pack of ['line', 'rounded', 'tabler', 'phosphor', 'solid']) {
      const markup = Icons.svgForPack(pack, name, 16);
      assert.match(markup, /^<svg/);
      assert.ok(markup.includes(`viewBox="${viewBoxes[pack]}"`));
      assert.ok(!markup.includes('shape-rendering="crispEdges"'));
      assert.ok(markup.includes('<path') || markup.includes('<circle') || markup.includes('<rect'));
      assert.ok(markup.includes('currentColor'));
    }
  }
});

test('icons: key shapes read as ordinary vector icons in every family', () => {
  Icons.setScale(1);
  const materialSearch = Icons.svgForPack('line', 'search', 16);
  assert.ok(materialSearch.includes('<path'));
  assert.ok(materialSearch.includes('fill="currentColor"'));
  assert.ok(!materialSearch.includes('<rect'));

  const lucideSearch = Icons.svgForPack('rounded', 'search', 16);
  assert.ok(lucideSearch.includes('<circle'));
  assert.ok(lucideSearch.includes('<path'));
  assert.ok(!lucideSearch.includes('<rect'));

  const tablerSearch = Icons.svgForPack('tabler', 'search', 16);
  assert.ok(tablerSearch.includes('<path'));
  assert.ok(tablerSearch.includes('stroke="currentColor"'));
  assert.ok(tablerSearch.includes('viewBox="0 0 24 24"'));

  const phosphorSearch = Icons.svgForPack('phosphor', 'search', 16);
  assert.ok(phosphorSearch.includes('<path'));
  assert.ok(phosphorSearch.includes('fill="currentColor"'));
  assert.ok(phosphorSearch.includes('viewBox="0 0 256 256"'));

  const filledTablerStar = Icons.svgForPack('tabler', 'starFilled', 16);
  assert.ok(filledTablerStar.includes('fill="currentColor"'));
  assert.ok(!filledTablerStar.includes('stroke="currentColor"'));

  const settings = Icons.svgForPack('line', 'settings', 16);
  assert.ok(settings.includes('<path'));
  assert.ok(!settings.includes('<rect'));

  const close = Icons.svgForPack('rounded', 'close', 16);
  assert.equal((close.match(/<path\b/g) || []).length, 2);
  assert.ok(!close.includes('<rect'));

  const folder = Icons.svgForPack('rounded', 'folder', 16);
  assert.ok(folder.includes('<path'));
  assert.ok(!folder.includes('<rect'));

  const puzzle = Icons.svgForPack('solid', 'puzzle', 16);
  assert.ok(puzzle.includes('<path'));
  assert.ok(!puzzle.includes('<rect'));

  for (const name of ['back', 'forward', 'download', 'shield']) {
    const markup = Icons.svgForPack('solid', name, 16);
    assert.ok(markup.includes('<path'));
    assert.ok(!markup.includes('<rect'));
  }
});

test('icons: буква профиля рисуется гладким текстом, а логотип остаётся пиксельным', () => {
  Icons.setScale(1);
  const letter = Icons.profileLetter('Роман', 18);
  assert.ok(letter.includes('<text'));
  assert.ok(letter.includes('>Р</text>'));
  assert.ok(letter.includes('shape-rendering="geometricPrecision"'));
  assert.ok(!letter.includes('crispEdges'));
  assert.ok(Icons.profileLetter('', 18).includes('>C</text>'));
  assert.ok(!Icons.profileLetter('1', 18).includes('<text'));
  assert.ok(Icons.profileLetter('1', 18).includes('<path'));

  assert.ok(Icons.svg('logo', 16).includes('shape-rendering="crispEdges"'));
});
