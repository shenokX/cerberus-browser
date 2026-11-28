(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CerberusCatalog = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const PROFILE_COLORS = [
    { id: 'yellow', value: '#866825', label: 'Жёлтый' },
    { id: 'orange', value: '#9a6240', label: 'Оранжевый' },
    { id: 'pink', value: '#a35173', label: 'Розовый' },
    { id: 'cyan', value: '#2b7284', label: 'Голубой' },
    { id: 'violet', value: '#7057a1', label: 'Фиолетовый' },
    { id: 'green', value: '#41795f', label: 'Зелёный' },
    { id: 'red', value: '#9e4d51', label: 'Красный' },
    { id: 'gray', value: '#686779', label: 'Серый' },
  ];

  const PROFILE_ICONS = [
    { id: 'work', label: 'Работа' },
    { id: 'home', label: 'Дом' },
    { id: 'personal', label: 'Личное' },
    { id: 'test', label: 'Тесты' },
    { id: 'game', label: 'Игры' },
    { id: 'study', label: 'Учёба' },
    { id: 'code', label: 'Код' },
    { id: 'privacy', label: 'Приватность' },
    { id: 'fire', label: 'Сгорающий' },
    { id: 'letter', label: 'Буква названия' },
  ];

  const PROFILE_ICON_ALIASES = {
    briefcase: 'work',
    home: 'home',
    user: 'personal',
    flask: 'test',
    gamepad: 'game',
    book: 'study',
    code: 'code',
    shield: 'privacy',
    tree: 'privacy',
    sliders: 'work',
  };

  const PROFILE_COLOR_ALIASES = {
    cedar: 'green',
    ocean: 'cyan',
    plum: 'violet',
    amber: 'orange',
    brick: 'red',
    teal: 'cyan',
    rose: 'pink',
    slate: 'gray',
  };

  const UI_ACCENTS = [
    {
      id: 'auto',
      label: 'Как в Cerberus',
      swatch: '#9db4c7',
      light: {
        accent: '#3f5d73',
        strong: '#334c5f',
        soft: '#e3e9ee',
        on: '#ffffff',
        focus: '#3a6f8f',
      },
      dark: {
        accent: '#9db4c7',
        strong: '#bccfdd',
        soft: '#22303a',
        on: '#11161a',
        focus: '#8cc6df',
      },
    },
    {
      id: 'yellow',
      label: 'Жёлтый',
      swatch: '#ffd23f',
      light: {
        accent: '#7a5a00',
        strong: '#5f4600',
        soft: '#fbf3d1',
        on: '#ffffff',
        focus: '#1d7fa3',
      },
      dark: {
        accent: '#ffd23f',
        strong: '#ffe27a',
        soft: '#332a16',
        on: '#241338',
        focus: '#2ec5f2',
      },
    },
    {
      id: 'orange',
      label: 'Оранжевый',
      swatch: '#ff9f1c',
      light: {
        accent: '#a34f00',
        strong: '#833f00',
        soft: '#fdebd9',
        on: '#ffffff',
        focus: '#1d7fa3',
      },
      dark: {
        accent: '#ff9f1c',
        strong: '#ffb75a',
        soft: '#332414',
        on: '#241338',
        focus: '#2ec5f2',
      },
    },
    {
      id: 'pink',
      label: 'Розовый',
      swatch: '#ff3d8b',
      light: {
        accent: '#b0185a',
        strong: '#8e1348',
        soft: '#fbe1ec',
        on: '#ffffff',
        focus: '#1d7fa3',
      },
      dark: {
        accent: '#ff3d8b',
        strong: '#ff76ad',
        soft: '#3a2030',
        on: '#241338',
        focus: '#2ec5f2',
      },
    },
    {
      id: 'cyan',
      label: 'Голубой',
      swatch: '#2ec5f2',
      light: {
        accent: '#0b6f8c',
        strong: '#085a72',
        soft: '#d9f3fa',
        on: '#ffffff',
        focus: '#1d7fa3',
      },
      dark: {
        accent: '#2ec5f2',
        strong: '#71d9f8',
        soft: '#12313a',
        on: '#241338',
        focus: '#2ec5f2',
      },
    },
    {
      id: 'violet',
      label: 'Фиолетовый',
      swatch: '#8b5cf6',
      light: {
        accent: '#4a2a78',
        strong: '#3a1f60',
        soft: '#ece4f7',
        on: '#ffffff',
        focus: '#1d7fa3',
      },
      dark: {
        accent: '#a78bfa',
        strong: '#c4b1fc',
        soft: '#2c2340',
        on: '#241338',
        focus: '#2ec5f2',
      },
    },
    {
      id: 'green',
      label: 'Зелёный',
      swatch: '#3ddc84',
      light: {
        accent: '#1c6b3f',
        strong: '#14512f',
        soft: '#ddf5e7',
        on: '#ffffff',
        focus: '#1d7fa3',
      },
      dark: {
        accent: '#3ddc84',
        strong: '#78e9ab',
        soft: '#143023',
        on: '#241338',
        focus: '#2ec5f2',
      },
    },
    {
      id: 'gray',
      label: 'Серый',
      swatch: '#8e88a0',
      light: {
        accent: '#4f4a5c',
        strong: '#3c3847',
        soft: '#eceaf1',
        on: '#ffffff',
        focus: '#1d7fa3',
      },
      dark: {
        accent: '#b9b2c6',
        strong: '#d3cddd',
        soft: '#2b2733',
        on: '#241338',
        focus: '#2ec5f2',
      },
    },
  ];

  const UI_ICON_SCALES = [
    { id: 'normal', label: 'Обычные', scale: 1 },
    { id: 'large', label: 'Крупные', scale: 1.25 },
  ];

  const PROFILE_TYPES = [
    {
      id: 'normal',
      label: 'Обычный',
      description: 'История, cookies и кэш сохраняются между запусками.',
    },
    {
      id: 'burn',
      label: 'Сгорающий',
      description:
        'История, cookies и кэш удаляются при закрытии. Пароли, закладки и расширения остаются.',
    },
  ];

  const PERMISSIONS = [
    { id: 'camera', label: 'Камера', description: 'Съёмка изображения и видео' },
    { id: 'microphone', label: 'Микрофон', description: 'Запись звука' },
    { id: 'geolocation', label: 'Геолокация', description: 'Определение местоположения' },
    { id: 'notifications', label: 'Уведомления', description: 'Показ уведомлений сайта' },
  ];

  const SEARCH_ENGINES = {
    duckduckgo: {
      label: 'DuckDuckGo',
      url: 'https://duckduckgo.com/?q=',
    },
    google: {
      label: 'Google',
      url: 'https://www.google.com/search?q=',
    },
    yandex: {
      label: 'Яндекс',
      url: 'https://yandex.ru/search/?text=',
    },
  };

  function normalizeColorId(id) {
    const normalized = PROFILE_COLOR_ALIASES[id] || id;
    return PROFILE_COLORS.some((item) => item.id === normalized) ? normalized : 'yellow';
  }

  function normalizeIconId(id) {
    const normalized = PROFILE_ICON_ALIASES[id] || id;
    return PROFILE_ICONS.some((item) => item.id === normalized) ? normalized : 'personal';
  }

  function colorValue(id) {
    const normalized = normalizeColorId(id);
    const entry = PROFILE_COLORS.find((item) => item.id === normalized);
    return entry ? entry.value : PROFILE_COLORS[0].value;
  }

  function colorLabel(id) {
    const normalized = PROFILE_COLOR_ALIASES[id] || id;
    const entry = PROFILE_COLORS.find((item) => item.id === normalized);
    return entry ? entry.label : PROFILE_COLORS[0].label;
  }

  function iconValue(id) {
    return PROFILE_ICON_ALIASES[id] || id;
  }

  function normalizeAccentId(id) {
    return UI_ACCENTS.some((item) => item.id === id) ? id : 'auto';
  }

  function accentPalette(id, dark) {
    const normalized = normalizeAccentId(id);
    const entry = UI_ACCENTS.find((item) => item.id === normalized) || UI_ACCENTS[0];
    return dark ? entry.dark : entry.light;
  }

  function normalizeIconScale(id) {
    return UI_ICON_SCALES.some((item) => item.id === id) ? id : 'normal';
  }

  function iconScaleValue(id) {
    const entry = UI_ICON_SCALES.find((item) => item.id === normalizeIconScale(id));
    return entry ? entry.scale : 1;
  }

  function contrastOn(value) {
    const hex = String(value || '').replace('#', '');
    if (hex.length !== 6) {
      return '#241338';
    }
    const red = parseInt(hex.slice(0, 2), 16) / 255;
    const green = parseInt(hex.slice(2, 4), 16) / 255;
    const blue = parseInt(hex.slice(4, 6), 16) / 255;
    const channel = (component) =>
      component <= 0.03928
        ? component / 12.92
        : Math.pow((component + 0.055) / 1.055, 2.4);
    const luminance =
      0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
    return luminance > 0.42 ? '#241338' : '#ffffff';
  }

  function luminance(value) {
    const hex = String(value || '').replace('#', '');
    if (hex.length !== 6) {
      return 0;
    }
    const channel = (component) =>
      component <= 0.03928
        ? component / 12.92
        : Math.pow((component + 0.055) / 1.055, 2.4);
    return (
      0.2126 * channel(parseInt(hex.slice(0, 2), 16) / 255) +
      0.7152 * channel(parseInt(hex.slice(2, 4), 16) / 255) +
      0.0722 * channel(parseInt(hex.slice(4, 6), 16) / 255)
    );
  }

  function contrastRatio(first, second) {
    const left = luminance(first);
    const right = luminance(second);
    const light = Math.max(left, right);
    const dark = Math.min(left, right);
    return (light + 0.05) / (dark + 0.05);
  }

  function applyTokens(root, tokens) {
    if (!root || !tokens || typeof tokens !== 'object') {
      return;
    }
    for (const [key, value] of Object.entries(tokens)) {
      if (typeof value === 'string') {
        root.style.setProperty(`--${key}`, value);
      }
    }
  }

  return {
    PERMISSIONS,
    PROFILE_COLORS,
    PROFILE_COLOR_ALIASES,
    PROFILE_ICONS,
    PROFILE_ICON_ALIASES,
    PROFILE_TYPES,
    SEARCH_ENGINES,
    UI_ACCENTS,
    UI_ICON_SCALES,
    accentPalette,
    applyTokens,
    colorLabel,
    colorValue,
    contrastOn,
    contrastRatio,
    iconScaleValue,
    iconValue,
    normalizeAccentId,
    normalizeColorId,
    normalizeIconId,
    normalizeIconScale,
  };
});
