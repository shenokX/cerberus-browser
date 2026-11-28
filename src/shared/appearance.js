(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CerberusAppearance = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const PALETTE_ID_PATTERN = /^[a-z0-9-]{1,48}$/;
  const ICON_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
  const UNSAFE_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
  const SVG_LIMIT = 8192;
  const PATH_LIMIT = 4096;
  const POINTS_LIMIT = 2048;

  const CURATED_PALETTES = [
    {
      id: 'cerberus',
      label: 'Cerberus',
      description: 'Графитовая основа с мягким сине-серым акцентом.',
      swatches: ['#f2f3f4', '#3f5d73', '#9db4c7', '#15171a'],
      light: {
        bg: '#f2f3f4',
        surface: '#ffffff',
        'surface-2': '#e7eaed',
        'surface-3': '#d9dde1',
        border: '#cfd4da',
        text: '#1b1e22',
        muted: '#5f6872',
        accent: '#3f5d73',
        'accent-strong': '#334c5f',
        'accent-soft': '#e3e9ee',
        'on-accent': '#ffffff',
        danger: '#b23a48',
        'danger-soft': '#f7e3e6',
        'on-danger': '#ffffff',
        warning: '#8a5a12',
        focus: '#3a6f8f',
        'chrome-bg': '#e9ebee',
        field: '#eceef1',
      },
      dark: {
        bg: '#15171a',
        surface: '#1d2024',
        'surface-2': '#262a2f',
        'surface-3': '#31363c',
        border: '#30353b',
        text: '#e8ebee',
        muted: '#9aa3ad',
        accent: '#9db4c7',
        'accent-strong': '#bccfdd',
        'accent-soft': '#22303a',
        'on-accent': '#11161a',
        danger: '#e58b93',
        'danger-soft': '#3a2226',
        'on-danger': '#1b0f11',
        warning: '#e0b26a',
        focus: '#8cc6df',
        'chrome-bg': '#0f1113',
        field: '#17191d',
      },
    },
    {
      id: 'graphite',
      label: 'Графит',
      description: 'Сдержанные серые поверхности и голубой акцент.',
      swatches: ['#eef1f4', '#1f6f8b', '#58c7e8', '#17202a'],
      light: {
        bg: '#eef1f4',
        surface: '#ffffff',
        'surface-2': '#e3e8ed',
        'surface-3': '#d2dae2',
        border: '#c6d0da',
        text: '#17202a',
        muted: '#5b6876',
        accent: '#1f6f8b',
        'accent-strong': '#17566d',
        'accent-soft': '#dcedf4',
        'on-accent': '#ffffff',
        danger: '#b3264f',
        'danger-soft': '#fbe4ea',
        'on-danger': '#ffffff',
        warning: '#8f5c0b',
        focus: '#0c7c9b',
        'chrome-bg': '#e8edf1',
      },
      dark: {
        bg: '#10151b',
        surface: '#171e26',
        'surface-2': '#202934',
        'surface-3': '#2a3542',
        border: '#354252',
        text: '#edf2f7',
        muted: '#a3b0bf',
        accent: '#58c7e8',
        'accent-strong': '#8adcf3',
        'accent-soft': '#17313b',
        'on-accent': '#08161c',
        danger: '#ff6b8b',
        'danger-soft': '#351b24',
        'on-danger': '#1d0a10',
        warning: '#ffc46b',
        focus: '#62d6ff',
        'chrome-bg': '#0d1217',
      },
    },
    {
      id: 'verdant',
      label: 'Зелень',
      description: 'Тёплые светлые тона и глубокий зелёный акцент.',
      swatches: ['#f2f5ef', '#2f6f4e', '#6fd18d', '#19231a'],
      light: {
        bg: '#f2f5ef',
        surface: '#ffffff',
        'surface-2': '#e6ecdf',
        'surface-3': '#d5dfcc',
        border: '#cbd6c2',
        text: '#19231a',
        muted: '#5e6d5c',
        accent: '#2f6f4e',
        'accent-strong': '#24583d',
        'accent-soft': '#dfeee3',
        'on-accent': '#ffffff',
        danger: '#b23b3b',
        'danger-soft': '#f8e3e3',
        'on-danger': '#ffffff',
        warning: '#8a5a12',
        focus: '#1e7a69',
        'chrome-bg': '#edf2e9',
      },
      dark: {
        bg: '#101610',
        surface: '#171f18',
        'surface-2': '#202b21',
        'surface-3': '#2a382b',
        border: '#374839',
        text: '#eef4ea',
        muted: '#a8b5a5',
        accent: '#6fd18d',
        'accent-strong': '#9aeab1',
        'accent-soft': '#193324',
        'on-accent': '#08150c',
        danger: '#ff7a7a',
        'danger-soft': '#351a1a',
        'on-danger': '#1c0909',
        warning: '#f2c06a',
        focus: '#57d8bd',
        'chrome-bg': '#0c120d',
      },
    },
    {
      id: 'okean',
      label: 'Океан',
      description: 'Глубокий океан в тёмной схеме и тёплый песок в светлой.',
      swatches: ['#f3ead8', '#0d5c6e', '#f2c078', '#071a24'],
      light: {
        bg: '#f3ead8',
        surface: '#fbf7ed',
        'surface-2': '#eadfc8',
        'surface-3': '#ddcfb4',
        border: '#cfbf9f',
        text: '#1b2a33',
        muted: '#5a6d70',
        accent: '#0d5c6e',
        'accent-strong': '#084755',
        'accent-soft': '#d7e9e8',
        'on-accent': '#ffffff',
        danger: '#a83232',
        'danger-soft': '#f6dede',
        'on-danger': '#ffffff',
        warning: '#8a5a12',
        success: '#2d6a4f',
        'success-soft': '#dcece2',
        'on-success': '#ffffff',
        info: '#22607a',
        'info-soft': '#dbeaf0',
        'on-info': '#ffffff',
        focus: '#0c7c9b',
        'chrome-bg': '#eadfc8',
      },
      dark: {
        bg: '#071a24',
        surface: '#0d2531',
        'surface-2': '#14323f',
        'surface-3': '#1c4351',
        border: '#2a5566',
        text: '#e9f4f6',
        muted: '#9db9c1',
        accent: '#f2c078',
        'accent-strong': '#ffd79b',
        'accent-soft': '#123b46',
        'on-accent': '#10222a',
        danger: '#ff7b7b',
        'danger-soft': '#3a1d20',
        'on-danger': '#1c0909',
        warning: '#ffc46b',
        success: '#7de0b0',
        'success-soft': '#10352a',
        'on-success': '#06170f',
        info: '#74d6f2',
        'info-soft': '#0d303c',
        'on-info': '#06161c',
        focus: '#6be0f5',
        'chrome-bg': '#05141c',
      },
    },
    {
      id: 'espresso',
      label: 'Эспрессо',
      description: 'Тёплый эспрессо в тёмной схеме и сливочный крем в светлой.',
      swatches: ['#f6efe4', '#7b3f1d', '#e6a866', '#1a100b'],
      light: {
        bg: '#f6efe4',
        surface: '#fffaf3',
        'surface-2': '#ece0cf',
        'surface-3': '#ddccb5',
        border: '#cfbba2',
        text: '#2b1c12',
        muted: '#6e5a49',
        accent: '#7b3f1d',
        'accent-strong': '#633017',
        'accent-soft': '#efe0d2',
        'on-accent': '#fffaf3',
        danger: '#a53030',
        'danger-soft': '#f5dfdc',
        'on-danger': '#ffffff',
        warning: '#8a5a10',
        success: '#376b47',
        'success-soft': '#deecdf',
        'on-success': '#ffffff',
        info: '#2b5f78',
        'info-soft': '#dceaf0',
        'on-info': '#ffffff',
        focus: '#a35a1b',
        'chrome-bg': '#ece0cf',
      },
      dark: {
        bg: '#1a100b',
        surface: '#241710',
        'surface-2': '#302015',
        'surface-3': '#3d2a1d',
        border: '#513a29',
        text: '#f5e9dc',
        muted: '#c0a891',
        accent: '#e6a866',
        'accent-strong': '#f5c489',
        'accent-soft': '#3b281b',
        'on-accent': '#2a160a',
        danger: '#ff7f6e',
        'danger-soft': '#3d1f1b',
        'on-danger': '#1e0b08',
        warning: '#f2c06a',
        success: '#86d9a7',
        'success-soft': '#173325',
        'on-success': '#07150d',
        info: '#82cfe8',
        'info-soft': '#152f38',
        'on-info': '#06161b',
        focus: '#f0b36b',
        'chrome-bg': '#140c08',
      },
    },
    {
      id: 'chernila',
      label: 'Чернила',
      description: 'Чернильная глубина и прохладная дымка, строгий нейтральный контраст.',
      swatches: ['#e8eef2', '#23384f', '#9fc2e6', '#0b1015'],
      light: {
        bg: '#e8eef2',
        surface: '#fbfcfd',
        'surface-2': '#dfe6ec',
        'surface-3': '#ced8e2',
        border: '#bcc9d5',
        text: '#131a22',
        muted: '#526171',
        accent: '#23384f',
        'accent-strong': '#16263a',
        'accent-soft': '#dce4ec',
        'on-accent': '#ffffff',
        danger: '#a12643',
        'danger-soft': '#f6dfe5',
        'on-danger': '#ffffff',
        warning: '#8a5a12',
        success: '#2b6a4b',
        'success-soft': '#dcece2',
        'on-success': '#ffffff',
        info: '#23637d',
        'info-soft': '#dbeaf0',
        'on-info': '#ffffff',
        focus: '#2d6f96',
        'chrome-bg': '#e2e9ee',
      },
      dark: {
        bg: '#0b1015',
        surface: '#121920',
        'surface-2': '#1a232d',
        'surface-3': '#232e3a',
        border: '#33414f',
        text: '#e6edf3',
        muted: '#9fb0c0',
        accent: '#9fc2e6',
        'accent-strong': '#c2dcf5',
        'accent-soft': '#172532',
        'on-accent': '#0a1620',
        danger: '#ff7a92',
        'danger-soft': '#351c24',
        'on-danger': '#1b080e',
        warning: '#f0c06a',
        success: '#7fd6a6',
        'success-soft': '#123326',
        'on-success': '#06150d',
        info: '#84d3ec',
        'info-soft': '#12303a',
        'on-info': '#06161b',
        focus: '#8acdf0',
        'chrome-bg': '#080d12',
      },
    },
    {
      id: 'kontrast',
      label: 'Контраст',
      description: 'Предельно высокий контраст: белый лист и чёрная ночь с жёлтым акцентом.',
      swatches: ['#ffffff', '#000000', '#ffd400', '#000000'],
      light: {
        bg: '#ffffff',
        surface: '#fdfdfd',
        'surface-2': '#f0f0f0',
        'surface-3': '#e0e0e0',
        border: '#9a9a9a',
        text: '#000000',
        muted: '#3f3f3f',
        accent: '#000000',
        'accent-strong': '#000000',
        'accent-soft': '#e8e8e8',
        'on-accent': '#ffffff',
        danger: '#b00020',
        'danger-soft': '#ffe5e9',
        'on-danger': '#ffffff',
        warning: '#7a4b00',
        success: '#006b3c',
        'success-soft': '#e0f3e8',
        'on-success': '#ffffff',
        info: '#004f99',
        'info-soft': '#e0edfa',
        'on-info': '#ffffff',
        focus: '#005fcc',
        'chrome-bg': '#ffffff',
      },
      dark: {
        bg: '#000000',
        surface: '#0b0b0b',
        'surface-2': '#151515',
        'surface-3': '#202020',
        border: '#6b6b6b',
        text: '#ffffff',
        muted: '#c8c8c8',
        accent: '#ffd400',
        'accent-strong': '#ffe45c',
        'accent-soft': '#2a2500',
        'on-accent': '#000000',
        danger: '#ff6b81',
        'danger-soft': '#2e0b12',
        'on-danger': '#000000',
        warning: '#ffcf5c',
        success: '#6be0a0',
        'success-soft': '#08291a',
        'on-success': '#000000',
        info: '#7cc7ff',
        'info-soft': '#082438',
        'on-info': '#000000',
        focus: '#7cc7ff',
        'chrome-bg': '#000000',
      },
    },
    {
      id: 'vino',
      label: 'Вино',
      description: 'Бордовое вино в тёмной схеме и тёплая пергаментная бумага в светлой.',
      swatches: ['#f2e8d8', '#6b1f35', '#e8a0b4', '#180b10'],
      light: {
        bg: '#f2e8d8',
        surface: '#fbf4e8',
        'surface-2': '#e7d8c2',
        'surface-3': '#d9c5aa',
        border: '#c9b291',
        text: '#2a1718',
        muted: '#6f5550',
        accent: '#6b1f35',
        'accent-strong': '#541528',
        'accent-soft': '#efd9df',
        'on-accent': '#fff7ec',
        danger: '#9d2b2b',
        'danger-soft': '#f5dede',
        'on-danger': '#ffffff',
        warning: '#8a5a12',
        success: '#3e6a4e',
        'success-soft': '#dfeadf',
        'on-success': '#ffffff',
        info: '#2e6078',
        'info-soft': '#dceaf0',
        'on-info': '#ffffff',
        focus: '#9b3a58',
        'chrome-bg': '#e9dbc6',
      },
      dark: {
        bg: '#180b10',
        surface: '#221016',
        'surface-2': '#2f171f',
        'surface-3': '#3d2029',
        border: '#56303a',
        text: '#f4e6e2',
        muted: '#c4a6a2',
        accent: '#e8a0b4',
        'accent-strong': '#f5bccb',
        'accent-soft': '#3c1c26',
        'on-accent': '#2b0912',
        danger: '#ff7a7a',
        'danger-soft': '#3b1919',
        'on-danger': '#1c0808',
        warning: '#f0c06a',
        success: '#84d6a4',
        'success-soft': '#153324',
        'on-success': '#06150c',
        info: '#82cfe8',
        'info-soft': '#142e38',
        'on-info': '#06161b',
        focus: '#ef9ab3',
        'chrome-bg': '#12070b',
      },
    },
    {
      id: 'arktika',
      label: 'Арктика',
      description: 'Ледяная светлая дымка и полярная ночь с холодным бирюзовым акцентом.',
      swatches: ['#edf7fb', '#0b6e8f', '#7bdcff', '#06141d'],
      light: {
        bg: '#edf7fb',
        surface: '#ffffff',
        'surface-2': '#dcecf4',
        'surface-3': '#c8e0ec',
        border: '#b4d2e0',
        text: '#102a38',
        muted: '#4f6f7d',
        accent: '#0b6e8f',
        'accent-strong': '#07566f',
        'accent-soft': '#d7eef7',
        'on-accent': '#ffffff',
        danger: '#a62f4b',
        'danger-soft': '#f8e0e6',
        'on-danger': '#ffffff',
        warning: '#8a5a12',
        success: '#2f6d5a',
        'success-soft': '#dcefe7',
        'on-success': '#ffffff',
        info: '#1f6484',
        'info-soft': '#d9edf7',
        'on-info': '#ffffff',
        focus: '#0784ad',
        'chrome-bg': '#e4f1f8',
      },
      dark: {
        bg: '#06141d',
        surface: '#0b1e2a',
        'surface-2': '#102938',
        'surface-3': '#173647',
        border: '#285064',
        text: '#e8f6fb',
        muted: '#9bbdcb',
        accent: '#7bdcff',
        'accent-strong': '#b1ebff',
        'accent-soft': '#0f3342',
        'on-accent': '#041820',
        danger: '#ff8096',
        'danger-soft': '#381a22',
        'on-danger': '#1b080e',
        warning: '#f5c86e',
        success: '#7fe0bd',
        'success-soft': '#0d3327',
        'on-success': '#04150f',
        info: '#86d8f5',
        'info-soft': '#0c3040',
        'on-info': '#04161e',
        focus: '#7bdcff',
        'chrome-bg': '#041018',
      },
    },
  ];

  const ICON_PACKS = [
    {
      id: 'line',
      label: 'Google Material',
      description: 'Официальные скруглённые формы Material Design.',
    },
    {
      id: 'rounded',
      label: 'Lucide',
      description: 'Тонкие контурные значки Lucide с мягкими соединениями.',
    },
    {
      id: 'tabler',
      label: 'Tabler Icons',
      description: 'Контурные значки Tabler с ровным штрихом и строгой геометрией.',
    },
    {
      id: 'phosphor',
      label: 'Phosphor Icons',
      description: 'Мягкие округлые формы Phosphor в насыщенном заполненном стиле.',
    },
    {
      id: 'solid',
      label: 'Bootstrap Icons',
      description: 'Плотные заполненные значки Bootstrap Icons.',
    },
  ];

  const COLOR_TOKEN_GROUPS = [
    {
      id: 'backgrounds',
      label: 'Фон и поверхности',
      keys: ['bg', 'chrome-bg', 'titlebar', 'surface', 'toolbar', 'field', 'surface-2', 'tab', 'tab-active', 'surface-3', 'hover'],
    },
    {
      id: 'text',
      label: 'Текст',
      keys: ['text', 'muted', 'toolbar-text', 'tab-text', 'field-text', 'on-accent', 'on-danger', 'on-success', 'on-info'],
    },
    {
      id: 'accent',
      label: 'Акцент',
      keys: ['accent', 'accent-strong', 'accent-soft', 'selection', 'focus'],
    },
    {
      id: 'borders',
      label: 'Рамки',
      keys: ['border'],
    },
    {
      id: 'states',
      label: 'Состояния',
      keys: ['danger', 'danger-soft', 'warning', 'success', 'success-soft', 'info', 'info-soft'],
    },
  ];

  const COLOR_TOKEN_LABELS = {
    bg: 'Фон страницы',
    'chrome-bg': 'Фон окна',
    titlebar: 'Заголовок окна',
    surface: 'Панели',
    toolbar: 'Панель инструментов',
    field: 'Поля ввода',
    'surface-2': 'Неактивные вкладки',
    tab: 'Вкладки',
    'tab-active': 'Активная вкладка',
    'surface-3': 'Выделение',
    hover: 'Наведение',
    text: 'Основной текст',
    muted: 'Приглушённый текст',
    'toolbar-text': 'Текст панели',
    'tab-text': 'Текст вкладок',
    'field-text': 'Текст полей',
    'on-accent': 'Текст на акценте',
    'on-danger': 'Текст на ошибках',
    'on-success': 'Текст на успехе',
    'on-info': 'Текст на информации',
    accent: 'Акцент',
    'accent-strong': 'Акцент при наведении',
    'accent-soft': 'Мягкий акцент',
    selection: 'Выделение текста',
    focus: 'Фокус',
    border: 'Рамки',
    danger: 'Ошибки',
    'danger-soft': 'Фон ошибок',
    warning: 'Предупреждения',
    success: 'Успех',
    'success-soft': 'Фон успеха',
    info: 'Информация',
    'info-soft': 'Фон информации',
  };

  function normalizePaletteId(value) {
    const raw = String(value || '')
      .trim()
      .toLowerCase();
    if (CURATED_PALETTES.some((item) => item.id === raw)) {
      return raw;
    }
    return PALETTE_ID_PATTERN.test(raw) ? raw : 'cerberus';
  }

  function isBuiltinPalette(id) {
    return CURATED_PALETTES.some((item) => item.id === id);
  }

  function curatedPalette(id) {
    const normalized = normalizePaletteId(id);
    return CURATED_PALETTES.find((item) => item.id === normalized) || CURATED_PALETTES[0];
  }

  function paletteForAccent(accent) {
    const value = String(accent || 'auto').toLowerCase();
    if (['cyan', 'gray'].includes(value)) {
      return 'graphite';
    }
    if (['green', 'orange', 'pink', 'red'].includes(value)) {
      return 'verdant';
    }
    return 'cerberus';
  }

  function normalizeIconPackId(value) {
    const raw = String(value || '')
      .trim()
      .toLowerCase();
    if (ICON_PACKS.some((item) => item.id === raw)) {
      return raw;
    }
    return PALETTE_ID_PATTERN.test(raw) ? raw : 'line';
  }

  function isBuiltinIconPack(id) {
    return ICON_PACKS.some((item) => item.id === id);
  }

  function safeIconName(value) {
    return typeof value === 'string' && ICON_NAME_PATTERN.test(value) && !UNSAFE_NAMES.has(value);
  }

  function normalizeName(value, fallback) {
    const name = String(value || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
    return name || fallback;
  }

  function fail(message) {
    throw new Error(message);
  }

  function parseNumber(value, label, min, max) {
    if (typeof value !== 'string' || !/^-?[0-9]+(?:\.[0-9]+)?$/.test(value.trim())) {
      fail(`Некорректное число SVG в атрибуте «${label}»`);
    }
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max) {
      fail(`Значение SVG «${label}» выходит за допустимые границы`);
    }
    return String(number);
  }

  function parseAttributes(text) {
    const attributes = new Map();
    let index = 0;
    while (index < text.length) {
      while (index < text.length && /\s/.test(text[index])) {
        index += 1;
      }
      if (index >= text.length) {
        break;
      }
      const match = /^([a-zA-Z][a-zA-Z0-9:_-]*)\s*=\s*("([^"]*)"|'([^']*)')/.exec(text.slice(index));
      if (!match) {
        fail('Атрибуты SVG должны быть в кавычках');
      }
      const name = match[1].toLowerCase();
      const value = match[3] === undefined ? match[4] : match[3];
      if (/[<>]/.test(value)) {
        fail('В значениях SVG недопустимы угловые скобки');
      }
      if (attributes.has(name)) {
        fail(`Атрибут SVG «${name}» повторяется`);
      }
      attributes.set(name, value.trim());
      index += match[0].length;
    }
    return attributes;
  }

  function normalizeViewBox(value) {
    const parts = String(value || '').trim().split(/[\s,]+/);
    if (parts.length !== 4) {
      fail('viewBox должен содержать четыре числа');
    }
    const numbers = parts.map((part, index) => {
      const min = index < 2 ? -64 : 1;
      return Number(parseNumber(part, 'viewBox', min, 64));
    });
    return numbers.join(' ');
  }

  function normalizeColor(value, label) {
    const text = String(value || '').trim();
    if (/^currentcolor$/i.test(text)) {
      return 'currentColor';
    }
    if (/^(none|transparent)$/i.test(text)) {
      return text.toLowerCase();
    }
    if (/^#[0-9a-f]{3,8}$/i.test(text)) {
      return text.toLowerCase();
    }
    fail(`Недопустимый цвет SVG в атрибуте «${label}»`);
  }

  function normalizeAttribute(tag, name, value) {
    if (name === 'd') {
      const text = String(value).trim();
      if (!text || text.length > PATH_LIMIT || !/^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]+$/.test(text)) {
        fail('Команды path содержат недопустимые символы');
      }
      return text;
    }
    if (name === 'points') {
      const text = String(value).trim();
      if (!text || text.length > POINTS_LIMIT || !/^[0-9eE.,+\-\s]+$/.test(text)) {
        fail('Точки фигуры SVG записаны неверно');
      }
      return text;
    }
    if (name === 'fill' || name === 'stroke') {
      return normalizeColor(value, name);
    }
    if (name === 'stroke-width') {
      return parseNumber(value, name, 0.1, 16);
    }
    if (name === 'opacity') {
      return parseNumber(value, name, 0, 1);
    }
    if (['x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2'].includes(name)) {
      const minimum = name === 'width' || name === 'height' || name === 'rx' || name === 'ry' || name === 'r' ? 0 : -64;
      return parseNumber(value, name, minimum, 64);
    }
    if (name === 'fill-rule' || name === 'clip-rule') {
      if (!/^(nonzero|evenodd)$/i.test(String(value).trim())) {
        fail('Правило заливки SVG должно быть nonzero или evenodd');
      }
      return String(value).trim().toLowerCase();
    }
    if (name === 'stroke-linecap') {
      if (!/^(butt|round|square)$/i.test(String(value).trim())) {
        fail('Окончание линии SVG записано неверно');
      }
      return String(value).trim().toLowerCase();
    }
    if (name === 'stroke-linejoin') {
      if (!/^(miter|round|bevel)$/i.test(String(value).trim())) {
        fail('Соединение линии SVG записано неверно');
      }
      return String(value).trim().toLowerCase();
    }
    fail(`Недопустимый атрибут SVG «${name}» для тега ${tag}`);
  }

  const TAG_ATTRIBUTES = {
    path: ['d'],
    rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
    circle: ['cx', 'cy', 'r'],
    ellipse: ['cx', 'cy', 'rx', 'ry'],
    line: ['x1', 'y1', 'x2', 'y2'],
    polyline: ['points'],
    polygon: ['points'],
    g: [],
  };
  const PRESENTATION_ATTRIBUTES = [
    'fill',
    'stroke',
    'stroke-width',
    'stroke-linecap',
    'stroke-linejoin',
    'fill-rule',
    'clip-rule',
    'opacity',
  ];

  function allowedAttributes(tag) {
    return new Set([...(TAG_ATTRIBUTES[tag] || []), ...PRESENTATION_ATTRIBUTES]);
  }

  function sanitizeIconSvg(value) {
    if (typeof value !== 'string') {
      fail('Значок должен быть строкой SVG');
    }
    const source = value.trim();
    if (!source || source.length > SVG_LIMIT) {
      fail('SVG значка пустой или слишком большой');
    }
    if (/<!--|<!\[cdata\[|<\!doctype|<\?/i.test(source)) {
      fail('В SVG недопустимы комментарии и служебные инструкции');
    }
    if (/(javascript|vbscript|data):|url\s*\(|@import|expression\s*\(/i.test(source)) {
      fail('В SVG найдена недопустимая ссылка');
    }
    if (/<\s*script|on[a-z]+\s*=|style\s*=|href\s*=|<foreignobject|<iframe|<object|<embed|<image|<use|<animate/i.test(source)) {
      fail('В SVG найдены недопустимые элементы или атрибуты');
    }

    const rootMatch = /^<\s*svg\b([\s\S]*?)>([\s\S]*?)<\s*\/\s*svg\s*>$/i.exec(source);
    if (!rootMatch) {
      fail('Значок должен содержать один корневой тег svg');
    }
    const rootAttributes = parseAttributes(rootMatch[1]);
    const rootAllowed = new Set([
      'viewbox',
      'width',
      'height',
      'fill',
      'stroke',
      'stroke-width',
      'stroke-linecap',
      'stroke-linejoin',
      'fill-rule',
      'clip-rule',
      'opacity',
    ]);
    for (const [name, attributeValue] of rootAttributes) {
      if (!rootAllowed.has(name)) {
        fail(`Недопустимый атрибут корневого svg «${name}»`);
      }
      if (name === 'width' || name === 'height') {
        parseNumber(attributeValue, name, 1, 64);
      }
    }
    const viewBox = rootAttributes.has('viewbox')
      ? normalizeViewBox(rootAttributes.get('viewbox'))
      : '0 0 16 16';
    let output = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" aria-hidden="true"`;
    for (const name of PRESENTATION_ATTRIBUTES) {
      if (rootAttributes.has(name)) {
        const normalized = normalizeAttribute('svg', name, rootAttributes.get(name));
        output += ` ${name}="${normalized}"`;
      }
    }
    output += '>';

    const body = rootMatch[2];
    let cursor = 0;
    let depth = 0;
    let nodeCount = 0;
    const stack = [];
    const tokenPattern = /<[^>]*>|[^<]+/g;
    let token = tokenPattern.exec(body);
    while (token) {
      const chunk = token[0];
      if (!chunk.startsWith('<')) {
        if (chunk.trim()) {
          fail('В SVG недопустим текст вне фигур');
        }
      } else {
        const inner = chunk.slice(1, -1).trim();
        if (inner.startsWith('/')) {
          const closing = inner.slice(1).trim().toLowerCase();
          if (stack.pop() !== closing) {
            fail('Нарушена вложенность тегов SVG');
          }
          output += `</${closing}>`;
          depth -= 1;
        } else {
          const selfClosing = /\/$/.test(inner);
          const tagText = selfClosing ? inner.slice(0, -1).trim() : inner;
          const tagMatch = /^([a-zA-Z][a-zA-Z0-9:_-]*)([\s\S]*)$/.exec(tagText);
          if (!tagMatch) {
            fail('Тег SVG записан неверно');
          }
          const tag = tagMatch[1].toLowerCase();
          if (tag === 'svg' || !TAG_ATTRIBUTES[tag]) {
            fail(`Недопустимый тег SVG «${tag}»`);
          }
          nodeCount += 1;
          if (nodeCount > 150) {
            fail('SVG значка содержит слишком много элементов');
          }
          const attributes = parseAttributes(tagMatch[2]);
          const allowed = allowedAttributes(tag);
          let markup = `<${tag}`;
          for (const [name, attributeValue] of attributes) {
            if (!allowed.has(name)) {
              fail(`Недопустимый атрибут SVG «${name}»`);
            }
            markup += ` ${name}="${normalizeAttribute(tag, name, attributeValue)}"`;
          }
          if (tag === 'path' && !attributes.has('d')) {
            fail('Фигура path должна содержать атрибут d');
          }
          if (tag === 'rect' && (!attributes.has('width') || !attributes.has('height'))) {
            fail('Фигура rect должна содержать ширину и высоту');
          }
          if (tag === 'circle' && !attributes.has('r')) {
            fail('Фигура circle должна содержать радиус');
          }
          if (tag === 'ellipse' && (!attributes.has('rx') || !attributes.has('ry'))) {
            fail('Фигура ellipse должна содержать два радиуса');
          }
          if (tag === 'line' && !['x1', 'y1', 'x2', 'y2'].every((name) => attributes.has(name))) {
            fail('Линия должна содержать обе точки');
          }
          if ((tag === 'polyline' || tag === 'polygon') && !attributes.has('points')) {
            fail('Фигура должна содержать точки');
          }
          markup += selfClosing ? '/>' : '>';
          output += markup;
          if (!selfClosing) {
            stack.push(tag);
            depth += 1;
            if (depth > 6) {
              fail('Слишком глубокая вложенность SVG');
            }
          }
        }
      }
      cursor = tokenPattern.lastIndex;
      token = tokenPattern.exec(body);
    }
    if (stack.length > 0) {
      fail('В SVG не закрыты теги');
    }
    if (cursor !== body.length) {
      fail('Не удалось разобрать SVG');
    }
    output += '</svg>';
    return output;
  }

  function normalizeIconPack(raw, fallbackId, options) {
    const settings = options || {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail('Файл набора иконок должен содержать объект JSON');
    }
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
      fail('Неизвестная версия схемы набора иконок');
    }
    const id = normalizePaletteId(raw.id || fallbackId || 'custom-icons');
    const base = isBuiltinIconPack(raw.base) ? raw.base : 'line';
    const overrides = {};
    const source = raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)
      ? raw.overrides
      : {};
    const entries = Object.entries(source);
    if (entries.length > 200) {
      fail('В наборе иконок слишком много переопределений');
    }
    for (const [name, svg] of entries) {
      if (!safeIconName(name)) {
        if (settings.strict !== false) {
          fail(`Недопустимое имя значка «${name}»`);
        }
        continue;
      }
      try {
        overrides[name] = sanitizeIconSvg(svg);
      } catch (error) {
        if (settings.strict !== false) {
          throw error;
        }
      }
    }
    return {
      schemaVersion: 1,
      id,
      name: normalizeName(raw.name, 'Свой набор иконок'),
      base,
      overrides,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  }

  function normalizeThemeTokens(raw, fallback) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const result = { ...fallback };
    for (const [key, value] of Object.entries(source)) {
      if (COLOR_TOKEN_LABELS[key] && typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim())) {
        result[key] = value.trim().toLowerCase();
      }
    }
    return result;
  }

  return {
    COLOR_TOKEN_GROUPS,
    COLOR_TOKEN_LABELS,
    CURATED_PALETTES,
    ICON_PACKS,
    PALETTE_ID_PATTERN,
    curatedPalette,
    isBuiltinIconPack,
    isBuiltinPalette,
    normalizeIconPack,
    normalizeIconPackId,
    normalizePaletteId,
    normalizeThemeTokens,
    paletteForAccent,
    sanitizeIconSvg,
  };
});
