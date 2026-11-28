'use strict';

const api = window.cerberus;
const updateWindowControls = window.mountWindowControls(api, showToast);
const catalog = window.CerberusCatalog;
const Icons = window.CerberusIcons;

const GROUP_COLORS = ['#ffd23f', '#ff9f1c', '#ff3d8b', '#2ec5f2', '#8b5cf6', '#3ddc84'];

const PAGE_META = {
  history: {
    title: 'История',
    subtitle: 'Посещённые страницы этого профиля',
    search: 'Поиск по истории',
  },
  bookmarks: {
    title: 'Закладки',
    subtitle: 'Сохранённые страницы этого профиля',
    search: 'Поиск по закладкам',
  },
  downloads: {
    title: 'Загрузки',
    subtitle: 'Файлы, загруженные в этом профиле',
  },
  extensions: {
    title: 'Расширения',
    subtitle: 'Расширения профиля и общий набор',
  },
  passwords: {
    title: 'Пароли',
    subtitle: 'Общие пароли для всех профилей',
    search: 'Поиск по сайту или логину',
  },
  settings: {
    title: 'Настройки',
    subtitle: 'Профиль, разрешения, данные и оформление',
  },
  burn: {
    title: 'Сжечь данные',
    subtitle: 'История, cookies, кэш и данные сайтов',
  },
  about: {
    title: 'О программе',
    subtitle: 'Cerberus и компоненты браузера',
  },
};

const INTERNAL_ICONS = {
  history: 'history',
  bookmarks: 'bookmark',
  downloads: 'download',
  extensions: 'puzzle',
  passwords: 'key',
  settings: 'settings',
  burn: 'fire',
  about: 'info',
};

const DOWNLOAD_STATES = {
  progressing: 'Загружается',
  paused: 'Приостановлено',
  completed: 'Завершено',
  cancelled: 'Отменено',
  interrupted: 'Прервано',
};

const RESULT_STATES = {
  installed: 'Установлено',
  already: 'Уже установлено',
  disabled: 'Отключено в профиле',
  missing: 'Не установлено',
  updated: 'Обновлено',
  error: 'Ошибка',
};

const SHARED_STATES = {
  installed: 'Установлено',
  disabled: 'Отключено в профиле',
  missing: 'Не установлено',
  error: 'Ошибка',
};

const app = {
  data: null,
  page: null,
  pagePending: null,
  pageData: null,
  pageQuery: '',
  pageLoading: false,
  pageSearchTimer: null,
  pageRefreshTimer: null,
  tabElements: new Map(),
  dragId: null,
  dropTarget: null,
  menuOpen: false,
  extensionMenuOpen: false,
  modalClose: null,
  revealed: new Map(),
  findOpen: false,
  findTabId: null,
  findTimer: null,
  suggestOpen: false,
  suggestItems: [],
  suggestIndex: -1,
  suggestTimer: null,
  suggestSeq: 0,
  suggestQuery: '',
  suggestOverlay: false,
  autofill: null,
  autofillOpen: false,
  autofillOverlay: null,
  autofillButtons: [],
  autofillBusy: false,
  autofillToolbarPending: false,
};

const elements = {};

function byId(id) {
  return document.getElementById(id);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined && text !== null) {
    node.textContent = String(text);
  }
  return node;
}

function setIcon(node, name, size) {
  if (!node) {
    return;
  }
  node.innerHTML = Icons.svg(name, size);
}

function displayUrl(url) {
  const value = String(url || '');
  if (!/^https?:\/\//i.test(value)) {
    return value;
  }
  try {
    const parsed = new URL(value);
    if (parsed.pathname === '/' && !parsed.search && !parsed.hash) {
      return parsed.host;
    }
  } catch {
    return value;
  }
  return value.replace(/^https?:\/\//i, '');
}

function iconNode(name, size, className) {
  const span = el('span', className);
  setIcon(span, name, size);
  return span;
}

function extensionIconNode(extension, className, size) {
  const container = el('span', className);
  const dataUrl = extension && typeof extension.icon === 'string' ? extension.icon : '';
  if (/^data:image\/(?:png|jpeg|webp|gif|bmp|x-icon);base64,/i.test(dataUrl)) {
    const image = document.createElement('img');
    image.src = dataUrl;
    image.alt = '';
    image.draggable = false;
    image.addEventListener('error', () => {
      container.replaceChildren(iconNode('puzzle', size || 18));
    });
    container.append(image);
    return container;
  }
  container.append(iconNode('puzzle', size || 18));
  return container;
}

function anchorRect(node) {
  const rect = node && node.getBoundingClientRect
    ? node.getBoundingClientRect()
    : elements.extensionsBtn.getBoundingClientRect();
  return {
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  };
}

async function launchExtension(extension, anchorNode) {
  if (!extension) {
    return;
  }
  closeExtensionsMenu();
  closeMenu();
  closeSuggestions();
  try {
    const result = await api.launchExtension(extension.id, anchorRect(anchorNode));
    if (result && result.notice) {
      showToast(result.notice);
    }
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function hydrateIcons(root) {
  for (const node of (root || document).querySelectorAll('[data-icon]')) {
    const name = node.dataset.icon;
    if (!name) {
      continue;
    }
    const size = node.dataset.iconSize ? Number(node.dataset.iconSize) : undefined;
    setIcon(node, name, size);
  }
}

function plural(count, one, few, many) {
  const abs = Math.abs(count) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) {
    return many;
  }
  if (last === 1) {
    return one;
  }
  if (last >= 2 && last <= 4) {
    return few;
  }
  return many;
}

function formatDateTime(value) {
  if (!value) {
    return '';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) {
    return `сегодня, ${time}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return `вчера, ${time}`;
  }
  return date.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 Б';
  }
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let size = bytes;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const rounded = size >= 10 || index === 0 ? Math.round(size) : size.toFixed(1);
  return `${rounded} ${units[index]}`;
}

function hostOf(url) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return String(url || '');
  }
}

function siteHostOf(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) {
      return '';
    }
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function profileColorOf(colorId) {
  return catalog.colorValue(colorId);
}

function profileTypeLabel(type) {
  const entry = catalog.PROFILE_TYPES.find((item) => item.id === type);
  return entry ? entry.label : 'Обычный';
}

function engineLabel() {
  const engine = app.data?.searchEngine || 'duckduckgo';
  return catalog.SEARCH_ENGINES[engine]?.label || 'DuckDuckGo';
}

function appendToast(message, type) {
  const root = elements.toastRoot;
  if (!root) {
    return;
  }
  const toast = el('div', `toast${type === 'error' ? ' is-error' : ''}`, message);
  root.append(toast);
  while (root.children.length > 4) {
    root.firstElementChild.remove();
  }
  setTimeout(() => {
    toast.remove();
  }, 4500);
}

function showToast(message, type) {
  if (api.showToast) {
    api.showToast(message, type).catch(() => appendToast(message, type));
    return;
  }
  appendToast(message, type);
}

const overlayState = { count: 0, request: 0 };

function setOverlaySnapshot(image) {
  const node = elements.surfaceSnapshot;
  if (!node) {
    return;
  }
  if (image) {
    node.style.backgroundImage = `url("${image}")`;
    node.classList.remove('hidden');
  } else {
    node.style.backgroundImage = '';
    node.classList.add('hidden');
  }
}

function beginOverlay() {
  overlayState.count += 1;
  const request = ++overlayState.request;
  return api
    .beginOverlay()
    .then((result) => {
      if (request !== overlayState.request) {
        return;
      }
      if (overlayState.count === 0) {
        api.endOverlay().catch(() => {});
        return;
      }
      setOverlaySnapshot(result && result.image ? result.image : null);
    })
    .catch(() => {
      if (request === overlayState.request && overlayState.count > 0) {
        setOverlaySnapshot(null);
      }
    });
}

function endOverlay() {
  if (overlayState.count > 0) {
    overlayState.count -= 1;
  }
  if (overlayState.count > 0) {
    return;
  }
  overlayState.request += 1;
  setOverlaySnapshot(null);
  api.endOverlay().catch(() => {});
}

function resolveDark(theme) {
  return (
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  );
}

function applyTheme() {
  const theme = app.data?.theme || 'system';
  const dark = typeof app.data?.dark === 'boolean' ? app.data.dark : resolveDark(theme);
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.fullscreen = app.data?.fullscreen ? 'true' : 'false';
  root.dataset.animations = app.data?.animations === false ? 'false' : 'true';
  const accent = catalog.accentPalette(app.data?.accent || 'auto', dark);
  if (app.data?.tokens) {
    catalog.applyTokens(root, app.data.tokens);
  } else {
    root.style.setProperty('--accent', accent.accent);
    root.style.setProperty('--accent-strong', accent.strong);
    root.style.setProperty('--accent-soft', accent.soft);
    root.style.setProperty('--on-accent', accent.on);
    root.style.setProperty('--focus', accent.focus);
  }
  Icons.setScale(catalog.iconScaleValue(app.data?.iconScale || 'normal'));
  const packData = app.data?.iconPackData || {};
  const packChanged = Icons.setPack(
    packData.base || app.data?.iconPack || 'line',
    packData.overrides || {},
  );
  if (packChanged) {
    hydrateIcons();
  }
  if (api.setDarkTheme && app.lastDarkTheme !== dark) {
    app.lastDarkTheme = dark;
    api.setDarkTheme(dark).catch(() => {
      app.lastDarkTheme = null;
    });
  }
}

async function syncThemeState() {
  const [state, panel] = await Promise.all([
    api.getState(),
    api.panelData('settings', ''),
  ]);
  if (state) {
    app.data = state;
    applyTheme();
    renderToolbar(state);
  }
  if (panel) {
    app.pageData = panel;
    renderPageBody();
  }
}

function avatarMarkup(profile, size) {
  if (profile.icon === 'letter') {
    return Icons.profileLetter(profile.name, size);
  }
  return Icons.profileIcon(profile.icon, size);
}

function paintAvatar(node, profile, size) {
  const color = profileColorOf(profile.color);
  node.style.background = color;
  node.style.color = catalog.contrastOn(color);
  node.innerHTML = avatarMarkup(profile, size);
  node.title = profile.name;
}

function renderStripAvatar(profile) {
  const node = elements.profileAvatar;
  if (!node) {
    return;
  }
  paintAvatar(node, profile, 14);
  node.classList.toggle('is-burn', profile.type === 'burn');
  if (profile.type === 'burn') {
    const flame = el('span', 'avatar-flame');
    setIcon(flame, 'fire', 8);
    node.append(flame);
  }
  elements.managerBtn.title =
    profile.type === 'burn'
      ? `Профиль «${profile.name}», сгорающий`
      : `Профиль «${profile.name}»`;
}

function renderTabs(data) {
  const strip = elements.tabstrip;
  const seen = new Set();
  const fragment = document.createDocumentFragment();
  const previousActive = app.renderedActiveTabId;
  app.renderedActiveTabId = data.activeTabId;

  for (const tab of data.tabs) {
    seen.add(tab.id);
    let node = app.tabElements.get(tab.id);
    if (!node) {
      node = createTabElement();
      app.tabElements.set(tab.id, node);
    }
    updateTabElement(node, tab, data);
    fragment.append(node);
  }

  for (const [id, node] of [...app.tabElements.entries()]) {
    if (seen.has(id)) {
      continue;
    }
    node.remove();
    app.tabElements.delete(id);
  }

  strip.insertBefore(fragment, elements.newTabBtn);
  if (data.activeTabId !== previousActive) {
    scrollTabIntoView(data.activeTabId);
    requestAnimationFrame(() => scrollTabIntoView(data.activeTabId));
  }
}

function scrollTabIntoView(tabId) {
  const node = app.tabElements.get(tabId);
  const strip = elements.tabstrip;
  if (!node || !strip) {
    return;
  }
  const stripRect = strip.getBoundingClientRect();
  const tabRect = node.getBoundingClientRect();
  const padding = 6;
  const reserve = elements.newTabBtn ? elements.newTabBtn.offsetWidth + 4 : 0;
  const leftEdge = stripRect.left + padding;
  const rightEdge = stripRect.right - reserve - padding;
  if (tabRect.left < leftEdge) {
    strip.scrollLeft -= leftEdge - tabRect.left;
  } else if (tabRect.right > rightEdge) {
    strip.scrollLeft += tabRect.right - rightEdge;
  }
}

function createTabElement() {
  const node = el('div', 'tab');
  node.draggable = true;
  const groupDot = el('span', 'tab-group-dot hidden');
  const favicon = el('span', 'tab-favicon');
  const spinner = el('span', 'tab-spinner');
  const title = el('span', 'tab-title');
  const close = el('button', 'tab-close');
  close.type = 'button';
  close.title = 'Закрыть вкладку';
  close.setAttribute('aria-label', 'Закрыть вкладку');
  close.innerHTML = Icons.svg('close', 12);
  node.append(groupDot, favicon, spinner, title, close);

  node.addEventListener('click', (event) => {
    if (event.target.closest('.tab-close')) {
      return;
    }
    api.activateTab(node.dataset.id).catch((error) => showToast(error.message, 'error'));
  });

  node.addEventListener('auxclick', (event) => {
    if (event.button === 1) {
      event.preventDefault();
      api.closeTab(node.dataset.id).catch((error) => showToast(error.message, 'error'));
    }
  });

  node.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    api.showTabMenu(node.dataset.id).catch((error) => showToast(error.message, 'error'));
  });

  close.addEventListener('click', (event) => {
    event.stopPropagation();
    api.closeTab(node.dataset.id).catch((error) => showToast(error.message, 'error'));
  });

  node.addEventListener('dragstart', (event) => {
    app.dragId = node.dataset.id;
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData('text/plain', node.dataset.id);
    } catch {
      // Некоторые среды не разрешают запись в dataTransfer.
    }
    setTimeout(() => node.classList.add('is-dragging'), 0);
  });

  node.addEventListener('dragend', () => {
    app.dragId = null;
    app.dropTarget = null;
    node.classList.remove('is-dragging');
    clearDropIndicators();
  });

  node.addEventListener('dragover', (event) => {
    if (!app.dragId || app.dragId === node.dataset.id) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const rect = node.getBoundingClientRect();
    const after = event.clientX > rect.left + rect.width / 2;
    clearDropIndicators();
    node.classList.add(after ? 'drop-after' : 'drop-before');
    app.dropTarget = { id: node.dataset.id, after };
  });

  node.addEventListener('dragleave', () => {
    node.classList.remove('drop-before', 'drop-after');
  });

  node.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const target = app.dropTarget;
    const dragId = app.dragId;
    clearDropIndicators();
    app.dragId = null;
    app.dropTarget = null;
    if (!dragId || !target || !app.data) {
      return;
    }
    const ids = app.data.tabs.map((tab) => tab.id).filter((id) => id !== dragId);
    let position = ids.indexOf(target.id);
    if (position < 0) {
      position = ids.length;
    } else if (target.after) {
      position += 1;
    }
    ids.splice(position, 0, dragId);
    api.reorderTabs(ids).catch((error) => showToast(error.message, 'error'));
  });

  return node;
}

function updateTabElement(node, tab, data) {
  const group = tab.groupId
    ? data.groups.find((item) => item.id === tab.groupId) || null
    : null;
  node.dataset.id = tab.id;
  node.classList.toggle('is-active', data.activeTabId === tab.id);
  node.classList.toggle('is-pinned', Boolean(tab.pinned));
  node.classList.toggle('is-loading', Boolean(tab.loading));
  node.classList.toggle('is-crashed', Boolean(tab.crashed));
  node.classList.toggle('is-frozen', Boolean(tab.frozen));
  node.classList.toggle('has-error', Boolean(tab.hasError));
  node.classList.toggle('has-group', Boolean(group));
  if (group) {
    node.style.setProperty('--group-color', group.color);
  } else {
    node.style.removeProperty('--group-color');
  }
  const groupDot = node.querySelector('.tab-group-dot');
  groupDot.classList.toggle('hidden', !group);
  const titleText = tab.title || (tab.isNewTab ? 'Новая вкладка' : tab.url);
  const notes = [];
  if (group) {
    notes.push(`Группа: ${group.name}`);
  }
  if (tab.frozen) {
    notes.push('Вкладка спит. Откройте её, чтобы загрузить страницу.');
  }
  if (tab.hasError) {
    notes.push('Страница не загрузилась.');
  }
  node.title = notes.length > 0 ? `${titleText}\n${notes.join('\n')}` : titleText;
  node.querySelector('.tab-title').textContent = titleText;
  const favicon = node.querySelector('.tab-favicon');
  favicon.classList.toggle('is-new', Boolean(tab.isNewTab));
  renderTabFavicon(favicon, tab);
}

function renderTabFavicon(container, tab) {
  if (app.data?.tabIcons === false && !tab.internal && !tab.isNewTab) {
    container.replaceChildren();
    delete container.dataset.iconKey;
    return;
  }
  if (tab.favicon) {
    let image = container.querySelector('img');
    if (!image) {
      container.replaceChildren();
      image = document.createElement('img');
      image.alt = '';
      container.append(image);
    }
    if (image.getAttribute('src') !== tab.favicon) {
      image.src = tab.favicon;
    }
    delete container.dataset.iconKey;
    return;
  }
  const key = tab.internal
    ? INTERNAL_ICONS[tab.internal] || 'globe'
    : tab.isNewTab
      ? 'logo'
      : 'globe';
  if (container.dataset.iconKey !== key) {
    container.innerHTML = Icons.svg(key, 16);
    container.dataset.iconKey = key;
  }
}

function clearDropIndicators() {
  for (const node of app.tabElements.values()) {
    node.classList.remove('drop-before', 'drop-after');
  }
}

function renderToolbar(data, forceAddress = false) {
  elements.backBtn.disabled = !data.canGoBack;
  elements.forwardBtn.disabled = !data.canGoForward;
  elements.reloadBtn.disabled = Boolean(data.panel) || Boolean(data.isNewTab);

  setIcon(elements.reloadIcon, data.loading ? 'close' : 'reload', 18);
  elements.reloadBtn.title = data.loading ? 'Остановить загрузку' : 'Обновить (Ctrl+R)';
  elements.reloadBtn.setAttribute(
    'aria-label',
    data.loading ? 'Остановить загрузку' : 'Обновить',
  );

  const security = data.secure || 'unknown';
  const securityMap = {
    secure: { icon: 'lock', title: 'Защищённое соединение HTTPS' },
    insecure: { icon: 'warning', title: 'Соединение не защищено' },
    internal: { icon: 'shield', title: 'Страница Cerberus' },
    unknown: { icon: 'globe', title: 'Адрес страницы' },
  };
  const securityInfo = securityMap[security] || securityMap.unknown;
  setIcon(elements.securityIcon, securityInfo.icon, 14);
  elements.securityIcon.className = `address-security ${security}`;
  elements.securityIcon.title = securityInfo.title;

  if (forceAddress || document.activeElement !== elements.addressInput) {
    elements.addressInput.value = displayUrl(data.url || '');
  }
  elements.addressInput.placeholder = `Поиск в ${engineLabel()} или адрес сайта`;

  const isSite = /^https?:/i.test(data.url || '');
  elements.bookmarkBtn.classList.toggle('hidden', !isSite);
  elements.fireproofBtn.classList.toggle('hidden', !isSite);
  elements.passwordBtn.classList.toggle('hidden', !isSite || !data.hasPassword);
  setIcon(elements.bookmarkIcon, data.bookmarked ? 'starFilled' : 'star', 16);
  elements.bookmarkBtn.classList.toggle('is-active', Boolean(data.bookmarked));
  elements.bookmarkBtn.title = data.bookmarked
    ? 'Удалить из закладок'
    : 'Добавить в закладки';

  elements.fireproofBtn.classList.toggle('is-fireproof', Boolean(data.fireproof));
  elements.fireproofBtn.title = data.fireproof
    ? 'Убрать из огнеупорных'
    : 'Сделать огнеупорным';
  elements.fireproofBtn.setAttribute(
    'aria-label',
    data.fireproof ? 'Убрать из огнеупорных' : 'Сделать огнеупорным',
  );

  renderPinnedExtensions(data);

  const storeListing = data.storeListing || null;
  elements.storeInstallBtn.classList.toggle('hidden', !storeListing);
  elements.storeInstallBtn.title = storeListing
    ? 'Установить это расширение из официального Chrome Web Store в Cerberus'
    : 'Установить расширение из официального Chrome Web Store';

  const adblock = data.adblock || {};
  const adblockReady = Boolean(adblock.available);
  const adblockOn = Boolean(adblock.enabled) && adblockReady;
  const adblockExcepted = Boolean(adblock.currentException);
  const adblockActive = adblockOn && !adblockExcepted;
  elements.adblockBtn.classList.toggle('is-active', adblockActive);
  elements.adblockBtn.classList.toggle('is-muted', !adblockActive);
  elements.adblockState.textContent = adblockActive ? 'Вкл' : 'Выкл';
  const adblockLabel = !adblockReady
    ? 'Выкл: блокировка рекламы недоступна'
    : !adblock.enabled
      ? 'Выкл: блокировка рекламы выключена во всём браузере Cerberus. Открыть настройки'
      : adblock.currentSite
        ? adblockExcepted
          ? `Выкл: ${adblock.currentSite} в исключениях, защита отключена. Включить блокировку на ${adblock.currentSite}`
          : `Вкл: защита включена на ${adblock.currentSite}. Отключить блокировку на ${adblock.currentSite}`
        : 'Вкл: блокировка рекламы включена. Открыть настройки';
  elements.adblockBtn.title = adblockLabel;
  elements.adblockBtn.setAttribute('aria-label', adblockLabel);

  renderStripAvatar(data.profile);

  document.title = data.title
    ? `${data.title} - Cerberus`
    : `${data.profile.name} - Cerberus`;
  document.documentElement.dataset.fullscreen = data.fullscreen ? 'true' : 'false';
}

function renderPinnedExtensions(data) {
  const container = elements.pinnedExtensions;
  container.replaceChildren();
  const items = Array.isArray(data.extensionItems) ? data.extensionItems : [];
  for (const extension of items.filter((item) => item.pinned)) {
    const button = el(
      'button',
      `pinned-extension${extension.action && extension.action.canLaunch ? '' : ' is-unavailable'}`,
    );
    button.type = 'button';
    button.dataset.extensionId = extension.id;
    button.title = extension.action && extension.action.canLaunch
      ? `${extension.name || 'Расширение'} - открыть`
      : `${extension.name || 'Расширение'}: ${
          (extension.action && extension.action.reason) || 'запуск недоступен'
        }`;
    button.setAttribute('aria-label', button.title);
    button.append(extensionIconNode(extension, '', 20));
    button.addEventListener('click', () => launchExtension(extension, button));
    container.append(button);
  }
  if (app.extensionMenuOpen) {
    renderExtensionsMenu();
  }
}

function buildExtensionsMenu() {
  const data = app.data || {};
  const items = Array.isArray(data.extensionItems) ? data.extensionItems : [];
  const menu = elements.extensionsMenu;
  menu.replaceChildren();
  if (items.length === 0) {
    menu.append(
      el(
        'div',
        'extension-menu-empty',
        'В этом профиле нет расширений. Откройте управление, чтобы установить или применить общий набор.',
      ),
    );
  } else {
    for (const extension of items) {
      const row = el('div', 'extension-menu-row');
      const launch = el('button', 'extension-menu-launch');
      launch.type = 'button';
      launch.disabled = !(extension.action && extension.action.canLaunch);
      launch.title = launch.disabled
        ? (extension.action && extension.action.reason) || 'Запуск недоступен'
        : `Открыть ${extension.name || 'расширение'}`;
      launch.append(extensionIconNode(extension, 'extension-menu-icon', 16));
      const main = el('span', 'extension-menu-main');
      main.append(el('span', 'extension-menu-name', extension.name || 'Расширение'));
      main.append(
        el(
          'span',
          'extension-menu-meta',
          extension.action && extension.action.canLaunch
            ? extension.action.kind === 'options'
              ? 'Нет popup - откроются настройки'
              : extension.pinned
                ? 'Закреплено'
                : 'Запустить'
            : (extension.action && extension.action.reason) || 'Запуск недоступен',
        ),
      );
      launch.append(main);
      launch.addEventListener('click', () => launchExtension(extension, launch));
      row.append(launch);

      const pin = el(
        'button',
        `extension-menu-pin${extension.pinned ? ' is-active' : ''}`,
      );
      pin.type = 'button';
      pin.title = extension.pinned ? 'Открепить от панели' : 'Закрепить на панели';
      pin.setAttribute('aria-label', pin.title);
      pin.append(iconNode('pin', 15));
      pin.addEventListener('click', async (event) => {
        event.stopPropagation();
        pin.disabled = true;
        try {
          if (extension.pinned) {
            await api.unpinExtension(extension.id);
          } else {
            await api.pinExtension(extension.id);
          }
        } catch (error) {
          showToast(error.message, 'error');
          pin.disabled = false;
        }
      });
      row.append(pin);
      menu.append(row);
    }
  }
  menu.append(el('div', 'menu-separator'));
  const manage = el('button', 'menu-item extension-menu-manage');
  manage.type = 'button';
  manage.append(iconNode('puzzle', 16, 'menu-icon'));
  manage.append(el('span', 'menu-label', 'Управление расширениями'));
  manage.addEventListener('click', () => {
    closeExtensionsMenu();
    openPanel('extensions').catch((error) => showToast(error.message, 'error'));
  });
  menu.append(manage);
}

function renderExtensionsMenu() {
  buildExtensionsMenu();
}

function openExtensionsMenu() {
  closeMenu();
  closeSuggestions();
  buildExtensionsMenu();
  const popup = elements.extensionsMenu;
  const rect = elements.extensionsBtn.getBoundingClientRect();
  const width = 330;
  const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
  const top = rect.bottom + 6;
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
  popup.style.maxHeight = `${Math.max(160, window.innerHeight - top - 12)}px`;
  beginOverlay();
  popup.classList.remove('hidden');
  app.extensionMenuOpen = true;
  elements.extensionsBtn.classList.add('is-active');
}

function closeExtensionsMenu() {
  if (!app.extensionMenuOpen) {
    return;
  }
  elements.extensionsMenu.classList.add('hidden');
  elements.extensionsBtn.classList.remove('is-active');
  app.extensionMenuOpen = false;
  endOverlay();
}

function toggleExtensionsMenu() {
  if (app.extensionMenuOpen) {
    closeExtensionsMenu();
  } else {
    openExtensionsMenu();
  }
}

function renderSurface(data) {
  const panelOpen = Boolean(data.panel);
  const errorOpen = Boolean(data.error) && !panelOpen;
  elements.page.classList.toggle('hidden', !panelOpen);
  elements.errorPage.classList.toggle('hidden', !errorOpen);
  elements.newTabPage.classList.toggle('hidden', panelOpen || errorOpen || !data.isNewTab);
  if (errorOpen) {
    renderError(data.error, data);
  }
}

function renderError(error, data) {
  const certificate = Number(error.code) === -202 || Number(error.code) === -201;
  elements.errorMark.innerHTML = Icons.svg(certificate ? 'shield' : 'warning', 40);
  elements.errorTitle.textContent = error.title || 'Не удалось открыть страницу';
  elements.errorText.textContent =
    error.text || 'Сайт не ответил или загрузка прервалась. Повторите попытку.';
  const parts = [];
  if (error.code) {
    parts.push(`Код ошибки: ${error.code}`);
  }
  if (error.detail) {
    parts.push(error.detail);
  }
  elements.errorDetail.textContent = parts.join('. ');
  elements.errorDetail.classList.toggle('hidden', parts.length === 0);
  elements.errorBack.classList.toggle('hidden', !data.canGoBack);
  elements.errorRetry.textContent = certificate ? 'Проверить снова' : 'Повторить';
}

function renderBookmarksBar(data) {
  const bar = elements.bookmarksBar;
  if (!bar) {
    return;
  }
  const visible = Boolean(data.bookmarksBar);
  bar.classList.toggle('hidden', !visible);
  document.documentElement.dataset.bookmarksBar = visible ? 'true' : 'false';
  if (!visible) {
    bar.replaceChildren();
    return;
  }
  const items = Array.isArray(data.bookmarksBarItems) ? data.bookmarksBarItems : [];
  bar.replaceChildren();
  if (items.length === 0) {
    bar.append(el('span', 'bookmarks-empty', 'Закладок пока нет'));
    return;
  }
  for (const item of items) {
    const host = hostOf(item.url);
    const button = el('button', 'bookmark-chip');
    button.type = 'button';
    button.title = `${item.title || host}\n${item.url}`;
    button.append(shortcutFavicon(item, host, 14), el('span', 'bookmark-chip-title', item.title || host));
    button.addEventListener('click', () => navigateTo(item.url));
    button.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      api.showBookmarkMenu(item.id).catch((error) => showToast(error.message, 'error'));
    });
    bar.append(button);
  }
}

function shortcutFavicon(item, host, size) {
  const wrap = el('span', 'shortcut-favicon');
  const source = item && typeof item.favicon === 'string' ? item.favicon : '';
  if (/^data:image\//i.test(source)) {
    const image = el('img');
    image.src = source;
    image.alt = '';
    image.width = size;
    image.height = size;
    image.loading = 'lazy';
    wrap.append(image);
  } else {
    wrap.innerHTML = Icons.profileLetter(host || hostOf(item && item.url), size - 2);
  }
  return wrap;
}

function applyShortcutData(data) {
  if (!data || !Array.isArray(data.shortcuts)) {
    return;
  }
  if (app.data) {
    app.data.shortcutItems = data.shortcuts;
    if (data.isNewTab !== false) {
      renderShortcuts(app.data);
    }
  }
  if (app.page === 'bookmarks' && app.pageData) {
    app.pageData.shortcuts = data.shortcuts;
  }
}

function renderShortcuts(data) {
  const grid = elements.shortcutsGrid;
  if (!grid) {
    return;
  }
  const items = Array.isArray(data.shortcutItems) ? data.shortcutItems : [];
  if (items.length === 0) {
    app.shortcutsEditing = false;
  }
  const editing = Boolean(app.shortcutsEditing) && items.length > 0;
  elements.shortcutsCount.textContent = items.length > 0 ? String(items.length) : '';
  elements.shortcutEditBtn.disabled = items.length === 0;
  elements.shortcutEditBtn.classList.toggle('is-active', editing);
  elements.shortcutEditBtn.setAttribute('aria-pressed', editing ? 'true' : 'false');
  elements.shortcutEditBtn.title = editing
    ? 'Завершить изменение быстрого доступа'
    : 'Изменить быстрый доступ';
  elements.shortcutEditBtn.setAttribute('aria-label', elements.shortcutEditBtn.title);
  grid.replaceChildren();
  grid.classList.toggle('is-editing', editing);

  if (items.length === 0) {
    const empty = el('div', 'shortcuts-empty');
    empty.append(
      el('span', null, 'Добавьте сохранённые закладки для быстрого перехода.'),
    );
    const choose = el('button', null, 'Выбрать из закладок');
    choose.type = 'button';
    choose.addEventListener('click', () => {
      openShortcutPicker().catch((error) => showToast(error.message, 'error'));
    });
    empty.append(choose);
    grid.append(empty);
    return;
  }

  for (const item of items) {
    const host = hostOf(item.url);
    const row = el('div', `shortcut-item${editing ? ' is-editing' : ''}`);
    const link = el('button', 'shortcut-link');
    link.type = 'button';
    link.title = `${item.title || host}\n${item.url}`;
    link.setAttribute(
      'aria-label',
      editing
        ? `Изменить название быстрого доступа: ${item.title || host}`
        : `Открыть ${item.title || host}`,
    );
    link.append(shortcutFavicon(item, host, 18), el('span', 'shortcut-title', item.title || host));
    link.addEventListener('click', () => {
      if (app.shortcutsEditing) {
        openShortcutEditor(item);
        return;
      }
      navigateTo(item.url);
    });
    const showMenu = () => {
      api.showShortcutMenu(item.id).catch((error) => showToast(error.message, 'error'));
    };
    link.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      showMenu();
    });
    link.addEventListener('keydown', (event) => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        showMenu();
      }
    });
    row.append(link);
    if (editing) {
      const remove = el('button', 'shortcut-remove');
      remove.type = 'button';
      remove.title = `Убрать «${item.title || host}» с быстрого доступа`;
      remove.setAttribute('aria-label', remove.title);
      setIcon(remove, 'close', 12);
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
          const result = await api.removeShortcut(item.id);
          applyShortcutData(result);
        } catch (error) {
          showToast(error.message, 'error');
          remove.disabled = false;
        }
      });
      row.append(remove);
    }
    grid.append(row);
  }
}

function openShortcutEditor(shortcut) {
  const shell = createModalShell({
    title: 'Название быстрого доступа',
    subtitle: shortcut.url,
  });
  const field = el('label');
  field.append(el('span', 'field-label', 'Название'));
  const input = el('input', 'text-input');
  input.type = 'text';
  input.maxLength = 200;
  input.value = shortcut.title || shortcut.url;
  field.append(input);
  const error = el('div', 'form-error');
  shell.body.append(field, error);

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const save = el('button', 'btn btn-primary', 'Сохранить');
  save.type = 'button';
  const submit = async () => {
    const title = input.value.trim();
    if (!title) {
      error.textContent = 'Введите название';
      input.focus();
      return;
    }
    save.disabled = true;
    try {
      const result = await api.updateShortcut(shortcut.id, title);
      applyShortcutData(result);
      shell.close();
    } catch (failure) {
      error.textContent = failure.message;
      save.disabled = false;
    }
  };
  save.addEventListener('click', submit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });
  shell.foot.append(cancel, save);
  input.focus();
  input.select();
}

async function openShortcutPicker() {
  const initial = await api.panelData('bookmarks', '');
  let bookmarks = Array.isArray(initial.items) ? initial.items : [];
  let shortcuts = Array.isArray(initial.shortcuts) ? initial.shortcuts : [];
  const shell = createModalShell({
    title: 'Быстрый доступ',
    subtitle: 'Выберите закладки для стартовой страницы',
    width: '520px',
  });
  const search = el('input', 'text-input shortcut-picker-search');
  search.type = 'search';
  search.placeholder = 'Поиск по закладкам';
  search.setAttribute('aria-label', 'Поиск по закладкам');
  const list = el('div', 'shortcut-picker-list');
  const note = el(
    'p',
    'card-note',
    'Быстрый доступ хранится в этом профиле отдельно от закладок. Удаление ссылки не удаляет закладку.',
  );
  shell.body.append(search, list, note);

  const renderChoices = () => {
    const needle = search.value.trim().toLocaleLowerCase('ru');
    const added = new Set(shortcuts.map((item) => item.bookmarkId));
    const visible = bookmarks.filter(
      (item) =>
        !needle ||
        String(item.title || '')
          .toLocaleLowerCase('ru')
          .includes(needle) ||
        item.url.toLocaleLowerCase('ru').includes(needle),
    );
    list.replaceChildren();
    if (bookmarks.length === 0) {
      const empty = el('div', 'shortcut-picker-empty');
      empty.append(el('span', null, 'В этом профиле пока нет закладок.'));
      const open = el('button', 'btn btn-secondary', 'Открыть закладки');
      open.type = 'button';
      open.addEventListener('click', () => {
        shell.close();
        openPanel('bookmarks');
      });
      empty.append(open);
      list.append(empty);
      return;
    }
    if (visible.length === 0) {
      list.append(
        el(
          'div',
          'shortcut-picker-empty',
          needle ? 'По запросу ничего не найдено.' : 'Все закладки уже на быстром доступе.',
        ),
      );
      return;
    }
    for (const item of visible) {
      const isAdded = added.has(item.id);
      const choice = el('button', `shortcut-choice${isAdded ? ' is-added' : ''}`);
      choice.type = 'button';
      choice.disabled = isAdded;
      choice.title = `${item.title || hostOf(item.url)}\n${item.url}`;
      choice.setAttribute(
        'aria-label',
        isAdded
          ? `${item.title || item.url} уже на быстром доступе`
          : `Добавить ${item.title || item.url} на быстрый доступ`,
      );
      choice.append(shortcutFavicon(item, hostOf(item.url), 18));
      const main = el('span', 'shortcut-choice-main');
      main.append(el('span', 'shortcut-choice-title', item.title || hostOf(item.url)));
      main.append(el('span', 'shortcut-choice-url', item.url));
      choice.append(main);
      if (isAdded) {
        choice.append(el('span', 'shortcut-choice-badge', 'Добавлено'));
      } else {
        choice.append(iconNode('plus', 14, 'shortcut-choice-add'));
      }
      choice.addEventListener('click', async () => {
        choice.disabled = true;
        try {
          const result = await api.addShortcut(item.id);
          shortcuts = Array.isArray(result.shortcuts) ? result.shortcuts : shortcuts;
          applyShortcutData(result);
          renderChoices();
          showToast('Добавлено на стартовую страницу');
        } catch (error) {
          showToast(error.message, 'error');
          choice.disabled = false;
        }
      });
      list.append(choice);
    }
  };
  search.addEventListener('input', renderChoices);
  renderChoices();
  const done = el('button', 'btn btn-primary', 'Готово');
  done.type = 'button';
  done.addEventListener('click', shell.close);
  shell.foot.append(done);
  search.focus();
}

function renderNewTab(data) {
  const profile = data.profile;
  const profileLine = elements.newtabProfile;
  profileLine.replaceChildren();
  const avatar = el('span', 'avatar');
  paintAvatar(avatar, profile, 14);
  profileLine.append(avatar, el('span', null, `Профиль «${profile.name}»`));
  if (profile.type === 'burn') {
    profileLine.append(typeBadge());
  }

  elements.newtabInput.placeholder = `Поиск в ${engineLabel()} или адрес сайта`;
  renderShortcuts(data);

  const burn = profile.type === 'burn';
  const history = Array.isArray(data.recentHistory) ? data.recentHistory : [];
  const bookmarks = Array.isArray(data.recentBookmarks) ? data.recentBookmarks : [];
  const source = burn ? bookmarks : history;
  const fallback = burn ? [] : bookmarks;
  const tiles = elements.newtabTiles;
  tiles.replaceChildren();
  const tilesLabel = elements.newtabTilesLabel;
  tilesLabel.classList.add('hidden');

  const seen = new Set();
  const items = [];
  for (const item of [...source, ...fallback]) {
    const host = hostOf(item.url);
    if (!host || seen.has(host)) {
      continue;
    }
    seen.add(host);
    items.push(item);
    if (items.length >= 8) {
      break;
    }
  }

  if (items.length === 0) {
    const empty = el('div', 'tile-empty');
    empty.append(
      el(
        'div',
        null,
        burn ? 'Здесь появятся сайты из закладок' : 'Посещённые сайты появятся здесь',
      ),
    );
    const link = el('button', null, burn ? 'Открыть закладки' : 'Открыть историю');
    link.type = 'button';
    link.addEventListener('click', () => openPanel(burn ? 'bookmarks' : 'history'));
    empty.append(link);
    tiles.append(empty);
  } else {
    tilesLabel.textContent = burn ? 'Закладки' : 'Недавние сайты';
    tilesLabel.classList.remove('hidden');
    for (const item of items) {
      const host = hostOf(item.url);
      const tile = el('button', 'tile');
      tile.type = 'button';
      const icon = el('span', 'tile-icon');
      icon.innerHTML = Icons.profileLetter(host, 18);
      tile.append(icon);
      const title = el('span', 'tile-title', item.title || host);
      title.title = item.title || host;
      tile.append(title);
      tile.append(el('span', 'tile-host', host));
      tile.addEventListener('click', () => navigateTo(item.url));
      tiles.append(tile);
    }
  }

  let note = burn
    ? 'История, cookies и кэш удалятся при закрытии профиля. Пароли, закладки и расширения останутся.'
    : `История, cookies и входы профиля «${profile.name}» хранятся отдельно от других профилей.`;
  if (profile.fireproofCount > 0) {
    note += ` Огнеупорных сайтов: ${profile.fireproofCount}.`;
  }
  elements.newtabNote.textContent = note;
}

function navigateTo(url) {
  if (!url) {
    return;
  }
  closeMenu();
  api.navigate(url).catch((error) => showToast(error.message, 'error'));
}

function typeBadge() {
  const badge = el('span', 'type-badge');
  badge.append(iconNode('fire', 11), el('span', null, 'Сгорающий'));
  return badge;
}

function pageContent() {
  return el('div', 'page-content');
}

function renderPageShell() {
  const meta = PAGE_META[app.page];
  if (!meta) {
    return;
  }
  elements.pageTitle.textContent = meta.title;
  elements.pageSubtitle.textContent = meta.subtitle;
  elements.pageTools.replaceChildren();
  if (app.pageSearchTimer) {
    clearTimeout(app.pageSearchTimer);
    app.pageSearchTimer = null;
  }

  if (meta.search) {
    elements.pageTools.append(pageSearch(meta.search));
  }

  if (app.page === 'history') {
    elements.pageTools.append(
      iconButton('trash', 'Очистить историю', async () => {
        const confirmed = await confirmAction({
          title: 'Очистить историю?',
          message: 'Все записи истории этого профиля будут удалены.',
          detail: 'Закладки, пароли и данные сайтов останутся.',
          confirmLabel: 'Очистить',
          danger: true,
        });
        if (!confirmed) {
          return;
        }
        await api.clearHistory();
        await refreshPage();
        showToast('История очищена');
      }, true),
    );
  }

  if (app.page === 'downloads') {
    const clear = el('button', 'btn btn-secondary', 'Очистить завершённые');
    clear.type = 'button';
    clear.addEventListener('click', async () => {
      try {
        await api.clearDownloads();
        await refreshPage();
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
    elements.pageTools.append(clear);
  }

  if (app.page === 'extensions') {
    elements.pageTools.append(
      iconButton('reload', 'Обновить список', () => refreshPage()),
    );
  }

  if (app.page === 'passwords') {
    const importButton = el('button', 'btn btn-secondary', 'Импорт CSV');
    importButton.type = 'button';
    importButton.id = 'importPasswordsBtn';
    importButton.addEventListener('click', async () => {
      importButton.disabled = true;
      try {
        const result = await api.importPasswords();
        if (!result.canceled) {
          applyPageData(result.page);
          const total = result.imported + result.updated;
          if (total === 0) {
            showToast(
              result.skipped > 0
                ? `Подходящих строк нет, пропущено: ${result.skipped}`
                : 'В файле нет паролей',
              'error',
            );
          } else {
            const parts = [`Добавлено: ${result.imported}`, `обновлено: ${result.updated}`];
            if (result.skipped > 0) {
              parts.push(`пропущено: ${result.skipped}`);
            }
            showToast(parts.join(', '));
          }
        }
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        importButton.disabled = false;
      }
    });
    const exportButton = el('button', 'btn btn-secondary', 'Экспорт CSV');
    exportButton.type = 'button';
    exportButton.id = 'exportPasswordsBtn';
    exportButton.addEventListener('click', async () => {
      const confirmed = await confirmAction({
        title: 'Экспортировать пароли?',
        message: 'Пароли будут сохранены в файл CSV без шифрования.',
        detail: 'Храните файл в безопасном месте и удалите его после использования.',
        confirmLabel: 'Экспортировать',
        danger: true,
      });
      if (!confirmed) {
        return;
      }
      exportButton.disabled = true;
      try {
        const result = await api.exportPasswords();
        if (!result.canceled) {
          showToast('Пароли экспортированы');
        }
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        exportButton.disabled = false;
      }
    });
    const add = el('button', 'btn btn-primary');
    add.type = 'button';
    add.id = 'addPasswordBtn';
    add.append(iconNode('plus', 14), el('span', null, 'Добавить пароль'));
    add.addEventListener('click', () => openPasswordEditor(null));
    elements.pageTools.append(importButton, exportButton, add);
    updatePasswordTools();
  }
}

function updatePasswordTools() {
  if (app.page !== 'passwords') {
    return;
  }
  const enabled = Boolean(app.pageData?.enabled);
  const items = Array.isArray(app.pageData?.items) ? app.pageData.items : [];
  for (const id of ['importPasswordsBtn', 'exportPasswordsBtn', 'addPasswordBtn']) {
    const button = byId(id);
    if (button) {
      button.classList.toggle('hidden', !enabled);
    }
  }
  const exportButton = byId('exportPasswordsBtn');
  if (exportButton && enabled) {
    exportButton.disabled = items.length === 0;
  }
}

function pageSearch(placeholder) {
  const box = el('label', 'page-search');
  box.append(iconNode('search', 14));
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = placeholder;
  input.value = app.pageQuery;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.addEventListener('input', () => {
    if (app.pageSearchTimer) {
      clearTimeout(app.pageSearchTimer);
    }
    app.pageSearchTimer = setTimeout(() => {
      app.pageSearchTimer = null;
      app.pageQuery = input.value.trim();
      refreshPage();
    }, 220);
  });
  box.append(input);
  return box;
}

function renderPageLoading() {
  const content = pageContent();
  content.append(emptyBlock(null, 'Загрузка данных'));
  elements.pageBody.replaceChildren(content);
}

function renderPageBody() {
  const content = pageContent();
  elements.pageBody.replaceChildren(content);
  if (!app.page || !app.pageData) {
    content.append(emptyBlock(null, 'Загрузка данных'));
    return;
  }
  if (app.page === 'history') {
    renderHistory(content, app.pageData);
  } else if (app.page === 'bookmarks') {
    renderBookmarks(content, app.pageData);
  } else if (app.page === 'downloads') {
    renderDownloads(content, app.pageData);
  } else if (app.page === 'extensions') {
    renderExtensions(content, app.pageData);
  } else if (app.page === 'passwords') {
    renderPasswords(content, app.pageData);
  } else if (app.page === 'settings') {
    renderSettings(content, app.pageData);
  } else if (app.page === 'burn') {
    renderBurn(content, app.pageData);
  } else if (app.page === 'about') {
    renderAbout(content, app.pageData);
  }
  if (app.page === 'passwords') {
    updatePasswordTools();
  }
}

function emptyBlock(title, text) {
  const box = el('div', 'empty-block');
  if (title) {
    box.append(el('h2', null, title));
  }
  if (text) {
    box.append(el('p', null, text));
  }
  return box;
}

function sectionTitle(text, count) {
  const title = el('div', 'section-title');
  title.append(el('span', null, text));
  if (count !== undefined) {
    title.append(el('span', 'count', String(count)));
  }
  return title;
}

function iconButton(icon, title, onClick, danger) {
  const button = el('button', `icon-button${danger ? ' danger' : ''}`);
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  setIcon(button, icon, 16);
  button.addEventListener('click', async (event) => {
    event.stopPropagation();
    try {
      await onClick();
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
  return button;
}

function renderHistory(content, data) {
  const items = Array.isArray(data.items) ? data.items : [];
  if (app.data?.profile?.type === 'burn') {
    content.append(
      el(
        'p',
        'section-note',
        'История этого профиля удалится при закрытии. Закладки и пароли останутся.',
      ),
    );
  }
  if (items.length === 0) {
    content.append(
      emptyBlock(
        'История пуста',
        app.pageQuery ? 'По запросу ничего не найдено.' : 'Посещённые страницы появятся здесь.',
      ),
    );
    return;
  }

  const list = el('div', 'list');
  for (const item of items) {
    const row = el('div', 'list-row');
    row.append(iconNode('history', 15, 'list-icon'));
    const main = el('div', 'list-main');
    main.append(el('span', 'list-title', item.title || item.url));
    main.append(el('span', 'list-sub', item.url));
    row.append(main);
    row.append(el('span', 'list-meta', formatDateTime(item.visitedAt)));
    const actions = el('div', 'list-actions');
    actions.append(
      iconButton('trash', 'Удалить из истории', async () => {
        await api.removeHistory(item.id);
        await refreshPage();
      }, true),
    );
    row.append(actions);
    row.addEventListener('click', () => navigateTo(item.url));
    list.append(row);
  }
  content.append(list);
}

function renderBookmarks(content, data) {
  const items = Array.isArray(data.items) ? data.items : [];
  if (items.length === 0) {
    content.append(
      emptyBlock(
        'Закладок нет',
        app.pageQuery
          ? 'По запросу ничего не найдено.'
          : 'Нажмите на звезду в адресной строке, чтобы сохранить страницу.',
      ),
    );
    return;
  }

  const list = el('div', 'list');
  for (const item of items) {
    const row = el('div', 'list-row');
    row.append(iconNode('star', 15, 'list-icon'));
    const main = el('div', 'list-main');
    main.append(el('span', 'list-title', item.title || item.url));
    main.append(el('span', 'list-sub', item.url));
    row.append(main);
    const actions = el('div', 'list-actions');
    actions.append(
      iconButton('edit', 'Изменить название', () => openBookmarkEditor(item)),
      iconButton('trash', 'Удалить закладку', async () => {
        await api.removeBookmark(item.id);
        await refreshPage();
      }, true),
    );
    row.append(actions);
    row.addEventListener('click', () => navigateTo(item.url));
    list.append(row);
  }
  content.append(list);
}

function renderDownloads(content, data) {
  const items = Array.isArray(data.items) ? data.items : [];
  if (items.length === 0) {
    content.append(emptyBlock('Загрузок нет', 'Скачанные файлы появятся здесь.'));
    return;
  }

  const list = el('div', 'list');
  for (const item of items) {
    const state = item.state || 'interrupted';
    const row = el('div', 'list-row download-row is-static');
    row.append(iconNode(state === 'completed' ? 'file' : 'download', 15, 'list-icon'));
    const main = el('div', 'download-main');
    const title = el('span', 'list-title', item.filename || 'Файл');
    title.title = item.savePath || item.filename || '';
    main.append(title);
    main.append(el('span', 'list-sub', item.url || ''));

    const total = Number(item.totalBytes) || 0;
    const received = Number(item.receivedBytes) || 0;
    const percent =
      state === 'completed' ? 100 : total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
    const barClass =
      state === 'paused'
        ? 'download-progress is-paused'
        : state === 'cancelled' || state === 'interrupted'
          ? 'download-progress is-error'
          : 'download-progress';
    const bar = el('div', barClass);
    const fill = el('span');
    fill.style.width = `${percent}%`;
    bar.append(fill);
    main.append(bar);

    const meta = el('div', 'list-meta');
    const parts = [DOWNLOAD_STATES[state] || state];
    if (total > 0) {
      parts.push(`${formatBytes(received)} из ${formatBytes(total)}`);
    } else if (received > 0) {
      parts.push(formatBytes(received));
    }
    meta.textContent = parts.join(', ');
    main.append(meta);

    row.append(main);

    const actions = el('div', 'extension-actions');
    if (state === 'progressing') {
      actions.append(downloadButton('pause', 'Пауза', item, 'pause'));
      actions.append(downloadButton('close', 'Отмена', item, 'cancel', true));
    } else if (state === 'paused') {
      actions.append(downloadButton('play', 'Продолжить', item, 'resume'));
      actions.append(downloadButton('close', 'Отмена', item, 'cancel', true));
    } else if (state === 'completed') {
      actions.append(downloadButton('external', 'Открыть', item, 'open'));
      actions.append(downloadButton('folder', 'Показать в папке', item, 'show'));
      actions.append(downloadButton('trash', 'Удалить из списка', item, 'remove', true));
    } else {
      actions.append(downloadButton('trash', 'Удалить из списка', item, 'remove', true));
    }
    row.append(actions);
    list.append(row);
  }
  content.append(list);
}

function downloadButton(icon, label, item, action, danger) {
  const button = el('button', `btn ${danger ? 'btn-danger-soft' : 'btn-secondary'}`);
  button.type = 'button';
  button.append(iconNode(icon, 14), el('span', null, label));
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await api.downloadAction(item.id, action);
      await refreshPage();
    } catch (error) {
      showToast(error.message, 'error');
      button.disabled = false;
    }
  });
  return button;
}

function renderExtensions(content, data) {
  const installed = Array.isArray(data.installed) ? data.installed : [];
  const shared = Array.isArray(data.shared) ? data.shared : [];
  const profiles = Array.isArray(data.profiles) ? data.profiles : [];

  content.append(sectionTitle('Блокировка рекламы'));
  const adblock = el('article', 'extension-card');
  const adblockHead = el('div', 'extension-head');
  adblockHead.append(
    iconNode('shield', 20, 'extension-icon'),
    (() => {
      const title = el('div', 'extension-title');
      title.append(el('h3', null, 'Ghostery Adblocker'));
      const meta = el('div', 'extension-meta');
      meta.textContent = data.adblock && data.adblock.available
        ? `Встроенный движок ${data.adblock.version || ''}, офлайн-правила`
        : 'Движок недоступен';
      title.append(meta);
      return title;
    })(),
  );
  adblock.append(adblockHead);
  adblock.append(
    el(
      'p',
      'extension-desc',
      'Официальный движок блокировки и локальный набор правил. Списки не загружаются из сети, посторонний JavaScript на страницы не вставляется.',
    ),
  );
  adblock.append(adblockControls(data.adblock));
  content.append(adblock);

  content.append(sectionTitle('Установка'));
  content.append(
    el(
      'p',
      'section-note',
      'Основные способы: папка с распакованным расширением, файл ZIP или CRX. Chrome Web Store загружает CRX3 через сервис обновлений.',
    ),
  );
  const installRow = el('div', 'install-row');
  installRow.append(
    installButton('folder', 'Установить из папки', 'folder'),
    installButton('file', 'Установить из ZIP или CRX', 'file'),
    installButton('store', 'Chrome Web Store', 'store'),
  );
  content.append(installRow);

  content.append(sectionTitle('В профиле', installed.length));
  if (installed.length === 0) {
    content.append(
      emptyBlock('Расширений нет', 'Установите расширение в этот профиль или примените общий набор.'),
    );
  } else {
    for (const extension of installed) {
      content.append(createExtensionCard(extension, profiles));
    }
  }

  content.append(sectionTitle('Общий набор', shared.length));
  content.append(
    el(
      'p',
      'section-note',
      'Общий набор хранит идентификаторы расширений. В каждом профиле свои разрешения, настройки, данные и авторизация. Расширение, отключённое в профиле, остаётся отключённым.',
    ),
  );
  if (shared.length === 0) {
    content.append(
      emptyBlock(
        'Общий набор пуст',
        'Нажмите «Применить ко всем» у установленного расширения, чтобы добавить его в общий набор.',
      ),
    );
  } else {
    for (const extension of shared) {
      content.append(createSharedCard(extension));
    }
  }
}

function installButton(icon, label, kind) {
  const button = el('button', 'btn btn-secondary');
  button.type = 'button';
  button.append(iconNode(icon, 14), el('span', null, label));
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      if (kind === 'store') {
        openStoreInstaller();
        return;
      }
      const record = await api.installExtension(kind);
      if (record) {
        showToast(`Расширение «${record.name}» установлено`);
        await refreshPage();
      }
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function permissionChips(extension) {
  const chips = el('div', 'chips');
  const permissions = Array.isArray(extension.permissions) ? extension.permissions : [];
  if (permissions.length === 0) {
    chips.append(el('span', 'chip is-accent', 'Без дополнительных разрешений'));
    return chips;
  }
  const shown = permissions.slice(0, 8);
  for (const permission of shown) {
    chips.append(el('span', 'chip', permission));
  }
  if (permissions.length > shown.length) {
    chips.append(el('span', 'chip', `+${permissions.length - shown.length}`));
  }
  return chips;
}

function extensionHead(extension, icon) {
  const head = el('div', 'extension-head');
  head.append(
    extension.icon
      ? extensionIconNode(extension, 'extension-icon', 20)
      : iconNode(icon, 20, 'extension-icon'),
  );
  const title = el('div', 'extension-title');
  title.append(el('h3', null, extension.name || 'Расширение'));
  const meta = el('div', 'extension-meta');
  const parts = [`Версия ${extension.version || '0'}`];
  if (extension.manifestVersion) {
    parts.push(`Manifest V${extension.manifestVersion}`);
  }
  meta.textContent = parts.join(', ');
  title.append(meta);
  head.append(title);
  return head;
}

function createExtensionCard(extension, profiles) {
  const card = el('article', 'extension-card');
  card.append(extensionHead(extension, 'puzzle'));

  if (extension.description) {
    card.append(el('p', 'extension-desc', extension.description));
  }
  card.append(permissionChips(extension));

  const toggle = el('label', 'switch');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = Boolean(extension.enabled);
  const track = el('span', 'switch-track');
  toggle.append(input, track, el('span', null, extension.enabled ? 'Включено' : 'Отключено'));
  input.addEventListener('change', async () => {
    const value = input.checked;
    input.disabled = true;
    try {
      const result = await api.toggleExtension(extension.id, value);
      applyPageData(result);
      showToast(value ? 'Расширение включено' : 'Расширение отключено');
    } catch (error) {
      input.checked = !value;
      input.disabled = false;
      showToast(error.message, 'error');
    }
  });
  card.append(toggle);

  if (extension.error) {
    const error = el('div', 'extension-error');
    error.append(el('span', null, `Ошибка загрузки: ${extension.error}`));
    const retry = el('button', 'btn btn-secondary', 'Повторить');
    retry.type = 'button';
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      try {
        const result = await api.retryExtension(extension.id);
        applyPageData(result);
        showToast('Расширение загружено повторно');
      } catch (failure) {
        showToast(failure.message, 'error');
        retry.disabled = false;
      }
    });
    error.append(retry);
    card.append(error);
  }

  const actionInfo = extension.action || {};
  if (!actionInfo.canLaunch && actionInfo.reason && !extension.error) {
    card.append(el('p', 'extension-unavailable', actionInfo.reason));
  }

  const actions = el('div', 'extension-actions');
  if (actionInfo.canLaunch) {
    actions.append(
      extensionAction(
        actionInfo.kind === 'options' ? 'Открыть настройки' : 'Открыть расширение',
        () => launchExtension(extension, elements.extensionsBtn),
      ),
    );
  }
  actions.append(
    extensionAction(extension.pinned ? 'Открепить' : 'Закрепить', async () => {
      if (extension.pinned) {
        await api.unpinExtension(extension.id);
      } else {
        await api.pinExtension(extension.id);
      }
      await refreshPage();
    }),
  );
  if (extension.fromShared) {
    actions.append(
      extensionAction('Обновить из Store', async () => {
        const results = await api.updateExtensionStore(extension.id);
        await refreshPage();
        showExtensionResults('Обновление расширения', results, () =>
          api.updateExtensionStore(extension.id),
        );
      }),
    );
    actions.append(
      extensionAction('Обновить из файла', async () => {
        const results = await api.updateExtensionFile(extension.id);
        if (!results) {
          return;
        }
        await refreshPage();
        showExtensionResults('Обновление расширения', results, () =>
          api.updateExtensionFile(extension.id),
        );
      }),
    );
  }
  actions.append(
    extensionAction('Применить ко всем', async () => {
      const results = await api.applyExtension(extension.id);
      await refreshPage();
      showExtensionResults('Применение расширения', results, () =>
        api.applyExtension(extension.id),
      );
    }),
  );
  actions.append(
    extensionAction(
      'Удалить из профиля',
      async () => {
        const confirmed = await confirmAction({
          title: 'Удалить расширение?',
          message: `Расширение «${extension.name}» будет удалено из профиля «${app.data.profile.name}».`,
          detail: extension.fromShared
            ? 'Копия в общем наборе сохранится. Другие профили не изменятся.'
            : 'Данные и настройки этого расширения в профиле будут потеряны.',
          confirmLabel: 'Удалить',
          danger: true,
        });
        if (!confirmed) {
          return;
        }
        const result = await api.removeExtension(extension.id);
        applyPageData(result);
        showToast('Расширение удалено из профиля');
      },
      true,
    ),
  );
  card.append(actions);
  return card;
}

function extensionAction(label, handler, danger) {
  const button = el('button', `btn ${danger ? 'btn-danger-soft' : 'btn-secondary'}`, label);
  button.type = 'button';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await handler();
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function createSharedCard(extension) {
  const card = el('article', 'extension-card');
  card.append(extensionHead(extension, 'store'));
  if (extension.description) {
    card.append(el('p', 'extension-desc', extension.description));
  }
  card.append(permissionChips(extension));

  const profiles = Array.isArray(extension.profiles) ? extension.profiles : [];
  if (profiles.length > 0) {
    const list = el('div', 'extension-profiles');
    for (const profile of profiles) {
      const row = el('div', 'extension-profile');
      const dot = el('span', 'profile-dot');
      dot.style.background = profileColorOf(profile.color);
      const name = el('span', 'extension-profile-name', profile.name);
      const status = el(
        'span',
        `extension-profile-status${
          profile.status === 'error'
            ? ' is-error'
            : profile.status === 'installed'
              ? ' is-ok'
              : ''
        }`,
        SHARED_STATES[profile.status] || profile.status,
      );
      if (profile.error) {
        status.title = profile.error;
      }
      row.append(dot, name, status);
      list.append(row);
    }
    card.append(list);
  }

  const actions = el('div', 'extension-actions');
  actions.append(
    extensionAction('Обновить из Store', async () => {
      const results = await api.updateExtensionStore(extension.id);
      await refreshPage();
      showExtensionResults('Обновление расширения', results, () =>
        api.updateExtensionStore(extension.id),
      );
    }),
  );
  actions.append(
    extensionAction('Обновить из файла', async () => {
      const results = await api.updateExtensionFile(extension.id);
      if (!results) {
        return;
      }
      await refreshPage();
      showExtensionResults('Обновление расширения', results, () =>
        api.updateExtensionFile(extension.id),
      );
    }),
  );
  actions.append(
    extensionAction('Применить ко всем', async () => {
      const results = await api.applySharedExtension(extension.id);
      await refreshPage();
      showExtensionResults('Применение расширения', results, () =>
        api.applySharedExtension(extension.id),
      );
    }),
  );
  actions.append(
    extensionAction(
      'Убрать из общего набора',
      async () => {
        const confirmed = await confirmAction({
          title: 'Убрать из общего набора?',
          message: `Расширение «${extension.name}» больше не будет предлагаться новым профилям.`,
          detail: 'В профилях, где расширение уже установлено, оно останется.',
          confirmLabel: 'Убрать',
          danger: false,
        });
        if (!confirmed) {
          return;
        }
        const result = await api.removeSharedExtension(extension.id);
        applyPageData(result);
        showToast('Расширение убрано из общего набора');
      },
      true,
    ),
  );
  card.append(actions);
  return card;
}

function applyPageData(data) {
  if (!data || typeof data !== 'object' || !app.page) {
    return;
  }
  app.pageData = data;
  renderPageBody();
}

function openStoreInstaller(prefill) {
  const shell = createModalShell({
    title: 'Chrome Web Store',
    subtitle: 'Расширение загружается как CRX3 и проверяется по подписи.',
  });
  const field = el('label');
  field.append(el('span', 'field-label', 'Ссылка или идентификатор расширения'));
  const input = el('input', 'text-input');
  input.type = 'text';
  input.placeholder = 'https://chromewebstore.google.com/detail/...';
  input.autocomplete = 'off';
  input.value = typeof prefill === 'string' ? prefill : '';
  field.append(input);
  const note = el(
    'p',
    'card-note',
    'Если расширение недоступно в сервисе обновлений, установите папку или файл CRX. Магазин может требовать действительный идентификатор и доступ к сервису.',
  );
  const error = el('div', 'form-error');
  shell.body.append(field, note, error);

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const submit = el('button', 'btn btn-primary', 'Установить');
  submit.type = 'button';
  const install = async () => {
    const value = input.value.trim();
    if (!value) {
      error.textContent = 'Вставьте ссылку или идентификатор расширения';
      input.focus();
      return;
    }
    error.textContent = '';
    submit.disabled = true;
    cancel.disabled = true;
    try {
      const record = await api.installExtensionStore(value);
      shell.close();
      showToast(`Расширение «${record.name}» установлено`);
      await refreshPage();
    } catch (failure) {
      error.textContent = failure.message;
      submit.disabled = false;
      cancel.disabled = false;
    }
  };
  submit.addEventListener('click', install);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      install();
    }
  });
  shell.foot.append(cancel, submit);
  input.focus();
}

function showExtensionResults(title, results, retry) {
  const list = Array.isArray(results) ? results : [];
  const shell = createModalShell({
    title,
    subtitle: 'Результат по каждому профилю.',
  });
  const container = el('div', 'result-list');
  const error = el('div', 'form-error');
  const render = (items) => {
    container.replaceChildren();
    for (const result of items) {
      const row = el('div', 'result-row');
      const profile = (app.pageData?.profiles || []).find(
        (item) => item.id === result.profileId,
      );
      const dot = el('span', 'profile-dot');
      dot.style.background = profileColorOf(profile?.color);
      const main = el('div', 'result-main');
      main.append(el('span', null, result.profileName || result.profileId || 'Профиль'));
      if (result.error) {
        main.append(el('span', 'result-error', result.error));
      }
      const status = el(
        'span',
        `result-status${
          result.status === 'error' ? ' is-error' : result.status === 'updated' || result.status === 'installed' ? ' is-ok' : ''
        }`,
        RESULT_STATES[result.status] || result.status,
      );
      row.append(dot, main, status);
      container.append(row);
    }
  };
  render(list);
  shell.body.append(container, error);

  const close = el('button', 'btn btn-secondary', 'Закрыть');
  close.type = 'button';
  close.addEventListener('click', shell.close);
  shell.foot.append(close);

  if (retry && list.some((item) => item.status === 'error')) {
    const again = el('button', 'btn btn-primary', 'Повторить ошибки');
    again.type = 'button';
    again.addEventListener('click', async () => {
      again.disabled = true;
      error.textContent = '';
      try {
        const next = await retry();
        shell.close();
        showExtensionResults(title, next, retry);
      } catch (failure) {
        error.textContent = failure.message;
        again.disabled = false;
      }
    });
    shell.foot.append(again);
  }
}

function openBookmarkEditor(bookmark) {
  const shell = createModalShell({
    title: 'Название закладки',
    subtitle: bookmark.url,
  });
  const field = el('label');
  field.append(el('span', 'field-label', 'Название'));
  const input = el('input', 'text-input');
  input.type = 'text';
  input.maxLength = 200;
  input.value = bookmark.title || bookmark.url;
  field.append(input);
  const error = el('div', 'form-error');
  shell.body.append(field, error);

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const save = el('button', 'btn btn-primary', 'Сохранить');
  save.type = 'button';
  const submit = async () => {
    const title = input.value.trim();
    if (!title) {
      error.textContent = 'Введите название';
      input.focus();
      return;
    }
    save.disabled = true;
    try {
      await api.updateBookmark(bookmark.id, title);
      shell.close();
      await refreshPage();
    } catch (failure) {
      error.textContent = failure.message;
      save.disabled = false;
    }
  };
  save.addEventListener('click', submit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });
  shell.foot.append(cancel, save);
  input.focus();
  input.select();
}

function renderPasswords(content, data) {
  const enabled = Boolean(data.enabled);
  if (!enabled) {
    const box = emptyBlock(
      'Общие пароли выключены',
      'Включите общие пароли в этом профиле, чтобы видеть пароли, сохранённые в других профилях.',
    );
    const enable = el('button', 'btn btn-primary', 'Включить общие пароли');
    enable.type = 'button';
    enable.addEventListener('click', async () => {
      enable.disabled = true;
      try {
        await api.setSharedPasswords(true);
        await refreshPage();
        showToast('Общие пароли включены');
      } catch (error) {
        showToast(error.message, 'error');
        enable.disabled = false;
      }
    });
    box.append(enable);
    content.append(box);
    return;
  }

  const query = app.pageQuery.trim().toLowerCase();
  const items = (Array.isArray(data.items) ? data.items : []).filter(
    (item) =>
      !query ||
      String(item.site || '').toLowerCase().includes(query) ||
      String(item.username || '').toLowerCase().includes(query),
  );
  if (items.length === 0) {
    content.append(
      emptyBlock(
        query ? 'Ничего не найдено' : 'Паролей нет',
        query
          ? 'Измените запрос или добавьте пароль для этого сайта.'
          : 'Нажмите «Добавить пароль» или импортируйте файл CSV.',
      ),
    );
    return;
  }

  content.append(
    el(
      'p',
      'section-note',
      'Пароли хранятся в защищённом хранилище Windows и доступны во всех профилях с включёнными общими паролями.',
    ),
  );

  const list = el('div', 'list');
  for (const item of items) {
    const row = el('div', 'password-row');
    row.append(iconNode('key', 16, 'list-icon'));
    const main = el('div', 'password-main');
    main.append(el('span', 'password-site', item.site));
    main.append(el('span', 'password-user', item.username));
    if (item.weak || item.reused) {
      const badges = el('span', 'password-badges');
      if (item.weak) {
        const badge = el('span', 'password-badge weak', 'Слабый');
        badge.title = 'Короче 12 символов или содержит мало разных символов';
        badges.append(badge);
      }
      if (item.reused) {
        const badge = el('span', 'password-badge reused', 'Повторяется');
        badge.title = 'Такой же пароль сохранён для другого сайта';
        badges.append(badge);
      }
      main.append(badges);
    }
    row.append(main);

    const revealed = app.revealed.get(item.id);
    const secret = el('span', 'password-secret', revealed || '********');
    if (revealed) {
      secret.title = revealed;
    }
    row.append(secret);

    const actions = el('div', 'password-actions');
    actions.append(
      iconButton(revealed ? 'eyeOff' : 'eye', revealed ? 'Скрыть пароль' : 'Показать пароль', async () => {
        if (app.revealed.has(item.id)) {
          app.revealed.delete(item.id);
          renderPageBody();
          return;
        }
        const value = await api.revealPassword(item.id);
        app.revealed.set(item.id, value);
        renderPageBody();
      }),
      iconButton('copy', 'Копировать пароль', async () => {
        try {
          const value = app.revealed.get(item.id) || (await api.revealPassword(item.id));
          await navigator.clipboard.writeText(value);
          showToast('Пароль скопирован');
        } catch (error) {
          showToast(error.message, 'error');
        }
      }),
      iconButton('edit', 'Изменить пароль', () => openPasswordEditor(item)),
      iconButton('trash', 'Удалить пароль', async () => {
        const confirmed = await confirmAction({
          title: 'Удалить пароль?',
          message: `Пароль для сайта ${item.site} будет удалён из общих паролей.`,
          detail: 'В других профилях этот пароль тоже перестанет быть доступен.',
          confirmLabel: 'Удалить',
          danger: true,
        });
        if (!confirmed) {
          return;
        }
        const next = await api.removePassword(item.id);
        app.revealed.delete(item.id);
        applyPageData(next);
        showToast('Пароль удалён');
      }, true),
    );
    row.append(actions);
    list.append(row);
  }
  content.append(list);
}

function randomIndex(length) {
  const limit = Math.floor(256 / length) * length;
  const bytes = new Uint8Array(1);
  do {
    crypto.getRandomValues(bytes);
  } while (bytes[0] >= limit);
  return bytes[0] % length;
}

function generatePassword(length = 20) {
  const groups = [
    'ABCDEFGHJKLMNPQRSTUVWXYZ',
    'abcdefghijkmnopqrstuvwxyz',
    '23456789',
    '!@#$%^&*',
  ];
  const all = groups.join('');
  const chars = groups.map((group) => group[randomIndex(group.length)]);
  while (chars.length < length) {
    chars.push(all[randomIndex(all.length)]);
  }
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const swap = randomIndex(index + 1);
    [chars[index], chars[swap]] = [chars[swap], chars[index]];
  }
  return chars.join('');
}

function openPasswordEditor(item) {
  const shell = createModalShell({
    title: item ? 'Изменить пароль' : 'Новый пароль',
    subtitle: 'Пароль доступен во всех профилях с общими паролями.',
  });
  const siteField = el('label');
  siteField.append(el('span', 'field-label', 'Сайт'));
  const siteInput = el('input', 'text-input');
  siteInput.type = 'text';
  siteInput.placeholder = 'example.com';
  siteInput.value = item ? item.site : '';
  siteField.append(siteInput);

  const userField = el('label');
  userField.append(el('span', 'field-label', 'Имя пользователя'));
  const userInput = el('input', 'text-input');
  userInput.type = 'text';
  userInput.autocomplete = 'off';
  userInput.value = item ? item.username : '';
  userField.append(userInput);

  const passwordField = el('div');
  passwordField.append(el('span', 'field-label', 'Пароль'));
  const passwordRow = el('div', 'password-field-row');
  const passwordInput = el('input', 'text-input');
  passwordInput.type = 'password';
  passwordInput.autocomplete = 'new-password';
  passwordInput.placeholder = item ? 'Оставьте пустым, чтобы не менять' : '';
  let passwordVisible = false;
  const reveal = iconButton('eye', 'Показать пароль', () => {
    passwordVisible = !passwordVisible;
    passwordInput.type = passwordVisible ? 'text' : 'password';
    setIcon(reveal, passwordVisible ? 'eyeOff' : 'eye', 16);
    reveal.title = passwordVisible ? 'Скрыть пароль' : 'Показать пароль';
    reveal.setAttribute('aria-label', reveal.title);
  });
  const generate = el('button', 'btn btn-secondary', 'Сгенерировать');
  generate.type = 'button';
  generate.addEventListener('click', () => {
    passwordInput.value = generatePassword();
    passwordInput.type = 'text';
    passwordVisible = true;
    setIcon(reveal, 'eyeOff', 16);
    reveal.title = 'Скрыть пароль';
    reveal.setAttribute('aria-label', 'Скрыть пароль');
    passwordInput.focus();
  });
  passwordRow.append(passwordInput, reveal, generate);
  passwordField.append(passwordRow);

  const error = el('div', 'form-error');
  shell.body.append(siteField, userField, passwordField, error);

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const save = el('button', 'btn btn-primary', 'Сохранить');
  save.type = 'button';
  const submit = async () => {
    const site = siteInput.value.trim();
    const username = userInput.value.trim();
    const password = passwordInput.value;
    if (!site) {
      error.textContent = 'Введите адрес сайта';
      siteInput.focus();
      return;
    }
    if (!username) {
      error.textContent = 'Введите имя пользователя';
      userInput.focus();
      return;
    }
    if (!item && !password) {
      error.textContent = 'Введите пароль';
      passwordInput.focus();
      return;
    }
    save.disabled = true;
    try {
      const next = await api.savePassword({
        id: item ? item.id : undefined,
        site,
        username,
        password,
      });
      shell.close();
      app.revealed.delete(item ? item.id : '');
      applyPageData(next);
      showToast(item ? 'Пароль изменён' : 'Пароль сохранён');
    } catch (failure) {
      error.textContent = failure.message;
      save.disabled = false;
    }
  };
  save.addEventListener('click', submit);
  passwordInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });
  shell.foot.append(cancel, save);
  siteInput.focus();
  if (item) {
    siteInput.select();
  }
}

function showPasswordPrompt(credentials) {
  if (!credentials || !credentials.site || !credentials.username) {
    return;
  }
  if (app.modalClose) {
    return;
  }
  const shell = createModalShell({
    title: 'Сохранить пароль?',
    subtitle: 'Пароль будет доступен во всех профилях с общими паролями.',
  });
  const summary = el('div', 'password-prompt');
  const siteRow = el('div', 'password-prompt-row');
  siteRow.append(el('span', 'field-label', 'Сайт'), el('span', null, credentials.site));
  const userRow = el('div', 'password-prompt-row');
  userRow.append(
    el('span', 'field-label', 'Имя пользователя'),
    el('span', null, credentials.username),
  );
  const secretRow = el('div', 'password-prompt-row');
  secretRow.append(el('span', 'field-label', 'Пароль'), el('span', null, '********'));
  summary.append(siteRow, userRow, secretRow);
  shell.body.append(summary);

  const later = el('button', 'btn btn-secondary', 'Не сейчас');
  later.type = 'button';
  later.addEventListener('click', shell.close);
  const save = el('button', 'btn btn-primary', 'Сохранить');
  save.type = 'button';
  save.addEventListener('click', async () => {
    save.disabled = true;
    const profile = app.data?.profile;
    const askFireproof = Boolean(
      profile &&
        profile.type === 'burn' &&
        !profile.fireproofPromptDismissed &&
        !app.data.fireproof,
    );
    try {
      await api.savePassword({
        site: credentials.site,
        username: credentials.username,
        password: credentials.password,
      });
      shell.close();
      showToast('Пароль сохранён');
      if (askFireproof) {
        setTimeout(() => suggestFireproof(credentials.site), 180);
      }
    } catch (error) {
      showToast(error.message, 'error');
      save.disabled = false;
    }
  });
  shell.foot.append(later, save);
}

function suggestFireproof(site) {
  const profile = app.data?.profile;
  if (!profile || profile.type !== 'burn' || profile.fireproofPromptDismissed) {
    return;
  }
  if (app.data.fireproof || !site || app.modalClose) {
    return;
  }
  const shell = createModalShell({
    title: 'Сохранить сайт при сжигании?',
    subtitle: `Сайт ${site} очищается при закрытии сгорающего профиля.`,
  });
  shell.body.append(
    el(
      'p',
      'card-note',
      'Огнеупорный сайт сохранит cookies и вход. Это удобно для почты, банка и других сайтов, куда вы возвращаетесь.',
    ),
  );
  const later = el('button', 'btn btn-secondary', 'Больше не предлагать');
  later.type = 'button';
  later.addEventListener('click', async () => {
    later.disabled = true;
    try {
      await api.dismissFireproofPrompt();
      shell.close();
    } catch (error) {
      later.disabled = false;
      showToast(error.message, 'error');
    }
  });
  const add = el('button', 'btn btn-primary', 'Сделать огнеупорным');
  add.type = 'button';
  add.addEventListener('click', async () => {
    add.disabled = true;
    try {
      await api.addFireproofSite(site);
      shell.close();
      showToast('Сайт добавлен в огнеупорные');
    } catch (error) {
      add.disabled = false;
      showToast(error.message, 'error');
    }
  });
  shell.foot.append(later, add);
}

function settingsCard(title, note, className) {
  const card = el('section', className ? `card ${className}` : 'card');
  card.append(el('h2', null, title));
  if (note) {
    card.append(el('p', 'card-note', note));
  }
  return card;
}

function renderSettings(content, data) {
  const tools = el('div', 'settings-tools');
  const search = el('label', 'settings-search');
  search.append(iconNode('search', 15));
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = 'Поиск по настройкам';
  input.setAttribute('aria-label', 'Поиск по настройкам');
  search.append(input);
  const reset = el('button', 'btn btn-secondary', 'Сбросить оформление');
  reset.type = 'button';
  tools.append(search, reset);
  content.append(tools);

  const grid = el('div', 'settings-grid');
  grid.append(
    settingsProfileCard(data),
    settingsTypeCard(data),
    settingsBrowserCard(data),
    settingsPasswordsCard(data),
    settingsAppearanceCard(data),
    settingsPerformanceCard(data),
    settingsFireproofCard(data),
    settingsCookiesCard(data),
    settingsPermissionsCard(data),
    settingsSecurityCard(),
    settingsAdblockCard(data),
    settingsDataCard(data),
  );
  const empty = el('div', 'empty-block hidden');
  empty.append(
    el('h2', null, 'Ничего не найдено'),
    el('p', null, 'Попробуйте другой запрос.'),
  );
  input.addEventListener('input', () => {
    const needle = input.value.trim().toLocaleLowerCase('ru');
    let visible = 0;
    for (const card of grid.querySelectorAll('.card')) {
      const matches = !needle || card.textContent.toLocaleLowerCase('ru').includes(needle);
      card.classList.toggle('hidden', !matches);
      if (matches) {
        visible += 1;
      }
    }
    empty.classList.toggle('hidden', visible > 0);
  });
  reset.addEventListener('click', async () => {
    const confirmed = await confirmAction({
      title: 'Сбросить оформление?',
      message: 'Тема, палитра, размер иконок и анимации вернутся к значениям по умолчанию.',
      detail: 'Настройки профилей, история и пароли не изменятся.',
      confirmLabel: 'Сбросить',
    });
    if (!confirmed) {
      return;
    }
    reset.disabled = true;
    try {
      await api.setTheme('system');
      await api.setAppearance({
        accent: 'auto',
        iconScale: 'normal',
        animations: true,
        tabIcons: true,
      });
      window.location.reload();
    } catch (error) {
      reset.disabled = false;
      showToast(error.message, 'error');
    }
  });
  content.append(grid, empty);
}

function settingsProfileCard(data) {
  const card = settingsCard('Профиль');
  const summary = el('div', 'profile-summary');
  const avatar = el('div', 'avatar avatar-lg');
  paintAvatar(avatar, data.profile, 28);
  const main = el('div', 'profile-summary-main');
  const title = el('h3');
  title.append(el('span', null, data.profile.name));
  if (data.profile.type === 'burn') {
    title.append(document.createTextNode(' '), typeBadge());
  }
  main.append(title);
  main.append(el('p', null, 'Отдельные cookies, входы и история'));
  summary.append(avatar, main);
  card.append(summary);
  const actions = el('div', 'panel-actions');
  const manager = el('button', 'btn btn-secondary', 'Менеджер профилей');
  manager.type = 'button';
  manager.addEventListener('click', () => {
    api.openManager().catch((error) => showToast(error.message, 'error'));
  });
  actions.append(manager);
  card.append(actions);
  return card;
}

function settingsTypeCard(data) {
  const burn = data.profile.type === 'burn';
  const card = settingsCard(
    'Тип профиля',
    burn
      ? 'История, cookies и кэш удаляются при закрытии. Пароли, закладки и расширения остаются.'
      : 'История, cookies и кэш сохраняются между запусками.',
  );
  const segmented = el('div', 'segmented');
  for (const type of catalog.PROFILE_TYPES) {
    const button = el('button', data.profile.type === type.id ? 'is-active' : '');
    button.type = 'button';
    button.append(
      iconNode(type.id === 'burn' ? 'fire' : 'user', 14),
      el('span', null, type.label),
    );
    button.addEventListener('click', async () => {
      if (data.profile.type === type.id) {
        return;
      }
      if (type.id === 'burn') {
        const confirmed = await confirmAction({
          title: 'Сделать профиль сгорающим?',
          message:
            'История, cookies и кэш будут удаляться при каждом закрытии профиля.',
          detail:
            'Пароли, закладки, настройки и расширения сохранятся. Огнеупорные сайты сохранят вход.',
          confirmLabel: 'Сделать сгорающим',
          danger: true,
        });
        if (!confirmed) {
          return;
        }
      }
      try {
        const next = await api.setProfileType(type.id);
        applyPageData(next);
        showToast(
          type.id === 'burn'
            ? 'Профиль станет сгорающим'
            : 'Профиль будет сохранять данные',
        );
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
    segmented.append(button);
  }
  card.append(segmented);
  return card;
}

function settingsBrowserCard(data) {
  const card = settingsCard(
    'Браузер',
    'Поиск, панель закладок и значки вкладок. Эти настройки не меняют оформление.',
  );

  const tabIconRow = el('div', 'setting-row');
  const tabIconLabel = el('div', 'setting-label');
  tabIconLabel.append(el('strong', null, 'Значки сайтов на вкладках'));
  tabIconLabel.append(el('span', null, 'Показывать значки страниц слева от названия'));
  const tabIconToggle = el('label', 'switch');
  const tabIconInput = document.createElement('input');
  tabIconInput.type = 'checkbox';
  tabIconInput.checked = data.tabIcons !== false;
  const tabIconTrack = el('span', 'switch-track');
  tabIconToggle.append(tabIconInput, tabIconTrack);
  tabIconInput.addEventListener('change', async () => {
    tabIconInput.disabled = true;
    try {
      await api.setAppearance({ tabIcons: tabIconInput.checked });
      app.data.tabIcons = tabIconInput.checked;
      app.pageData.tabIcons = tabIconInput.checked;
      renderTabs(app.data);
      showToast(tabIconInput.checked ? 'Значки вкладок включены' : 'Значки вкладок скрыты');
    } catch (error) {
      tabIconInput.checked = !tabIconInput.checked;
      showToast(error.message, 'error');
    } finally {
      tabIconInput.disabled = false;
    }
  });
  tabIconRow.append(tabIconLabel, tabIconToggle);
  card.append(tabIconRow);

  const barRow = el('div', 'setting-row');
  const barLabel = el('div', 'setting-label');
  barLabel.append(el('strong', null, 'Панель закладок'));
  barLabel.append(el('span', null, 'Показывать закладки под адресной строкой'));
  const barToggle = el('label', 'switch');
  const barInput = document.createElement('input');
  barInput.type = 'checkbox';
  barInput.checked = Boolean(data.bookmarksBar);
  const barTrack = el('span', 'switch-track');
  barToggle.append(
    barInput,
    barTrack,
    el('span', 'switch-state', data.bookmarksBar ? 'Показана' : 'Скрыта'),
  );
  barInput.addEventListener('change', async () => {
    barInput.disabled = true;
    try {
      const value = await api.toggleBookmarksBar();
      app.data.bookmarksBar = value;
      app.pageData.bookmarksBar = value;
      renderPageBody();
      showToast(value ? 'Панель закладок показана' : 'Панель закладок скрыта');
    } catch (error) {
      barInput.checked = !barInput.checked;
      barInput.disabled = false;
      showToast(error.message, 'error');
    }
  });
  barRow.append(barLabel, barToggle);
  card.append(barRow);

  const searchRow = el('div', 'setting-row');
  const searchLabel = el('div', 'setting-label');
  searchLabel.append(el('strong', null, 'Поисковая система'));
  searchLabel.append(el('span', null, 'Для адресной строки и новой вкладки'));
  const select = el('select', 'select');
  for (const [id, engine] of Object.entries(catalog.SEARCH_ENGINES)) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = engine.label;
    select.append(option);
  }
  select.value = data.searchEngine;
  select.addEventListener('change', async () => {
    select.disabled = true;
    try {
      const engine = await api.setSearchEngine(select.value);
      app.data.searchEngine = engine;
      app.pageData.searchEngine = engine;
      renderToolbar(app.data);
      renderNewTab(app.data);
      renderPageBody();
    } catch (error) {
      select.value = data.searchEngine;
      showToast(error.message, 'error');
    } finally {
      select.disabled = false;
    }
  });
  searchRow.append(searchLabel, select);
  card.append(searchRow);
  return card;
}

function settingsPasswordsCard(data) {
  const card = settingsCard(
    'Общие пароли',
    'Пароли доступны во всех профилях, где включены общие пароли. Хранилище защищено средствами Windows.',
  );
  const row = el('div', 'setting-row');
  const label = el('div', 'setting-label');
  label.append(el('strong', null, 'Использовать общие пароли'));
  label.append(
    el(
      'span',
      null,
      data.profile.sharedPasswords
        ? 'Пароли доступны в этом профиле'
        : 'Пароли скрыты в этом профиле',
    ),
  );
  const toggle = el('label', 'switch');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = Boolean(data.profile.sharedPasswords);
  const track = el('span', 'switch-track');
  toggle.append(input, track);
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      const next = await api.setSharedPasswords(input.checked);
      applyPageData(next);
    } catch (error) {
      input.checked = !input.checked;
      input.disabled = false;
      showToast(error.message, 'error');
    }
  });
  row.append(label, toggle);
  card.append(row);

  const actions = el('div', 'panel-actions');
  const open = el('button', 'btn btn-secondary', 'Открыть пароли');
  open.type = 'button';
  open.addEventListener('click', () => openPanel('passwords'));
  actions.append(open);
  card.append(actions);
  return card;
}

function settingsFireproofCard(data) {
  const sites = Array.isArray(data.fireproofSites) ? data.fireproofSites : [];
  const card = settingsCard(
    'Огнеупорные сайты',
    'Cookies и вход на этих сайтах сохраняются при сжигании и закрытии сгорающего профиля.',
  );
  if (sites.length === 0) {
    card.append(el('p', 'card-note', 'Огнеупорных сайтов пока нет.'));
  } else {
    const chips = el('div', 'chips');
    for (const site of sites.slice(0, 8)) {
      chips.append(el('span', 'chip is-accent', site));
    }
    if (sites.length > 8) {
      chips.append(el('span', 'chip', `+${sites.length - 8}`));
    }
    card.append(chips);
  }
  const actions = el('div', 'panel-actions');
  const open = el('button', 'btn btn-secondary', 'Настроить');
  open.type = 'button';
  open.addEventListener('click', () => openPanel('burn'));
  actions.append(open);
  card.append(actions);
  return card;
}

function settingsPermissionsCard(data) {
  const card = settingsCard(
    'Разрешения сайтов',
    'Действуют на уровне профиля. Если выбрано «Спрашивать», сайт получит запрос при первом обращении.',
  );
  const permissions = Array.isArray(data.permissions) ? data.permissions : [];
  for (const permission of permissions) {
    const row = el('div', 'setting-row');
    const label = el('div', 'setting-label');
    label.append(el('strong', null, permission.label));
    label.append(el('span', null, permission.description));
    const select = el('select', 'select');
    for (const [value, text] of [
      ['ask', 'Спрашивать'],
      ['allow', 'Разрешать'],
      ['block', 'Блокировать'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    select.value = permission.value;
    select.addEventListener('change', async () => {
      select.disabled = true;
      try {
        const result = await api.setPermission(permission.id, select.value);
        applyPageData(result);
      } catch (error) {
        select.value = permission.value;
        showToast(error.message, 'error');
      } finally {
        select.disabled = false;
      }
    });
    row.append(label, select);
    card.append(row);
  }
  return card;
}

function settingsCookiesCard(data) {
  const card = settingsCard(
    'Cookies и данные сайтов',
    'Сторонние cookies блокируются. Это может нарушить вход на некоторых сайтах.',
  );

  const cookiesRow = el('div', 'setting-row');
  const cookiesLabel = el('div', 'setting-label');
  cookiesLabel.append(el('strong', null, 'Блокировать сторонние cookies'));
  cookiesLabel.append(el('span', null, 'Удаляет сторонние Cookie и Set-Cookie'));
  const toggle = el('label', 'switch');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = Boolean(data.blockThirdPartyCookies);
  const track = el('span', 'switch-track');
  toggle.append(input, track);
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      const result = await api.setBlockThirdPartyCookies(input.checked);
      applyPageData(result);
    } catch (error) {
      input.checked = !input.checked;
      input.disabled = false;
      showToast(error.message, 'error');
    }
  });
  cookiesRow.append(cookiesLabel, toggle);
  card.append(cookiesRow);

  const decisionsRow = el('div', 'setting-row');
  const decisionsLabel = el('div', 'setting-label');
  decisionsLabel.append(el('strong', null, 'Решения для сайтов'));
  decisionsLabel.append(
    el(
      'span',
      null,
      `${data.permissionDecisionCount || 0} ${plural(
        data.permissionDecisionCount || 0,
        'запомненное решение',
        'запомненных решения',
        'запомненных решений',
      )}`,
    ),
  );
  const reset = el('button', 'btn btn-secondary', 'Сбросить');
  reset.type = 'button';
  reset.addEventListener('click', async () => {
    reset.disabled = true;
    try {
      const result = await api.resetPermissionDecisions();
      applyPageData(result);
      showToast('Решения для сайтов сброшены');
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      reset.disabled = false;
    }
  });
  decisionsRow.append(decisionsLabel, reset);
  card.append(decisionsRow);

  const allRow = el('div', 'setting-row');
  const allLabel = el('div', 'setting-label');
  allLabel.append(el('strong', null, 'Все данные профиля'));
  allLabel.append(el('span', null, 'Cookies, хранилища и кэш этого профиля'));
  const allButton = el('button', 'btn btn-danger-soft', 'Очистить');
  allButton.type = 'button';
  allButton.addEventListener('click', async () => {
    const confirmed = await confirmAction({
      title: 'Очистить все данные профиля?',
      message: `Будут удалены cookies, входы, хранилища и кэш профиля «${data.profile.name}».`,
      detail: 'История, закладки и расширения сохранятся. Отменить действие нельзя.',
      confirmLabel: 'Очистить всё',
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    allButton.disabled = true;
    try {
      const result = await api.clearSiteData('all');
      applyPageData(result);
      showToast('Данные профиля очищены');
    } catch (error) {
      showToast(error.message, 'error');
      allButton.disabled = false;
    }
  });
  allRow.append(allLabel, allButton);
  card.append(allRow);
  return card;
}

function settingsAdblockCard(data) {
  const card = settingsCard(
    'Блокировка рекламы и трекеров',
    'Ghostery Adblocker и офлайн-набор правил. Исключения действуют только на этот профиль.',
    'card-adblock',
  );
  card.append(adblockControls(data.adblock));
  return card;
}

function adblockControls(adblock) {
  const data = adblock && typeof adblock === 'object' ? adblock : {};
  const wrap = el('div', 'adblock-controls');

  const globalRow = el('div', 'setting-row');
  const globalLabel = el('div', 'setting-label');
  globalLabel.append(el('strong', null, 'Блокировать рекламу и трекеры'));
  globalLabel.append(
    el('span', null, data.enabled ? 'Защита включена для всех сайтов профиля' : 'Защита выключена во всём профиле'),
  );
  const globalToggle = el('label', 'switch');
  const globalInput = document.createElement('input');
  globalInput.type = 'checkbox';
  globalInput.checked = Boolean(data.enabled);
  const globalTrack = el('span', 'switch-track');
  globalToggle.append(
    globalInput,
    globalTrack,
    el('span', 'switch-state', data.enabled ? 'Включено' : 'Выключено'),
  );
  globalInput.addEventListener('change', async () => {
    globalInput.disabled = true;
    try {
      await api.setAdblockEnabled(globalInput.checked);
      await refreshPage({ preserveScroll: true });
    } catch (error) {
      globalInput.checked = !globalInput.checked;
      globalInput.disabled = false;
      showToast(error.message, 'error');
    }
  });
  globalRow.append(globalLabel, globalToggle);
  wrap.append(globalRow);

  const siteRow = el('div', 'setting-row');
  const siteLabel = el('div', 'setting-label');
  siteLabel.append(el('strong', null, 'Текущий сайт'));
  if (!data.currentSite) {
    siteLabel.append(el('span', null, 'Откройте сайт по http или https, чтобы настроить исключение'));
  } else if (data.currentException) {
    siteLabel.append(el('span', null, `Блокировка отключена на ${data.currentSite}`));
  } else {
    siteLabel.append(el('span', null, `${data.currentSite}: защита включена`));
  }
  const siteButton = el(
    'button',
    data.currentException ? 'btn btn-secondary' : 'btn btn-secondary',
    data.currentException ? 'Включить на сайте' : 'Отключить на сайте',
  );
  siteButton.type = 'button';
  siteButton.disabled = !data.currentSite || !data.enabled;
  siteButton.title = data.currentSite
    ? `${data.currentException ? 'Включить' : 'Отключить'} блокировку на ${data.currentSite}`
    : 'Сначала откройте сайт по http или https';
  siteButton.addEventListener('click', async () => {
    if (!data.currentSite) {
      return;
    }
    siteButton.disabled = true;
    try {
      await api.setAdblockException(data.currentSite, !data.currentException);
      await refreshPage({ preserveScroll: true });
    } catch (error) {
      siteButton.disabled = false;
      showToast(error.message, 'error');
    }
  });
  siteRow.append(siteLabel, siteButton);
  wrap.append(siteRow);

  if (!data.available) {
    wrap.append(
      el(
        'p',
        'adblock-status is-error',
        `Блокировка недоступна: ${data.engineError || 'не удалось загрузить набор правил'}.`,
      ),
    );
  }

  const exceptions = Array.isArray(data.exceptions) ? data.exceptions : [];
  const exceptionRow = el('div', 'adblock-exceptions');
  const exceptionHead = el('div', 'adblock-exceptions-head');
  const exceptionText = el('div', 'setting-label');
  exceptionText.append(el('strong', null, 'Исключения'));
  exceptionText.append(
    el(
      'span',
      null,
      exceptions.length === 0
        ? 'Исключений нет'
        : `${exceptions.length} ${plural(exceptions.length, 'сайт', 'сайта', 'сайтов')} без блокировки`,
    ),
  );
  exceptionHead.append(exceptionText);
  exceptionRow.append(exceptionHead);
  const exceptionList = el(
    'div',
    exceptions.length > 0 ? 'adblock-exception-list' : 'adblock-exception-list is-empty',
  );
  if (exceptions.length === 0) {
    exceptionList.append(
      el('p', 'adblock-empty', 'Здесь появятся сайты, на которых блокировка отключена.'),
    );
  } else {
    for (const site of exceptions) {
      const row = el('div', 'adblock-exception-row');
      row.append(iconNode('shieldCheck', 15, 'adblock-exception-icon'));
      row.append(el('span', 'adblock-exception-site', site));
      const remove = el('button', 'adblock-exception-remove', '×');
      remove.type = 'button';
      remove.title = `Включить блокировку на ${site}`;
      remove.setAttribute('aria-label', `Включить блокировку на ${site}`);
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        row.classList.add('is-busy');
        try {
          await api.setAdblockException(site, false);
          await refreshPage({ preserveScroll: true });
        } catch (error) {
          remove.disabled = false;
          row.classList.remove('is-busy');
          showToast(error.message, 'error');
        }
      });
      row.append(remove);
      exceptionList.append(row);
    }
  }
  exceptionRow.append(exceptionList);
  wrap.append(exceptionRow);

  const addRow = el('div', 'adblock-add');
  const addInput = el('input', 'text-input');
  addInput.type = 'text';
  addInput.placeholder = 'example.com';
  addInput.autocomplete = 'off';
  addInput.setAttribute('aria-label', 'Сайт без блокировки');
  const addButton = el('button', 'btn btn-secondary', 'Добавить сайт');
  addButton.type = 'button';
  const addSite = async () => {
    const value = addInput.value.trim();
    if (!value) {
      showToast('Укажите адрес сайта', 'error');
      addInput.focus();
      return;
    }
    addButton.disabled = true;
    addInput.disabled = true;
    try {
      await api.setAdblockException(value, true);
      addInput.value = '';
      await refreshPage({ preserveScroll: true });
      showToast(`Блокировка отключена на ${value}`);
    } catch (error) {
      addButton.disabled = false;
      addInput.disabled = false;
      showToast(error.message, 'error');
    }
  };
  addButton.addEventListener('click', addSite);
  addInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addSite();
    }
  });
  addRow.append(addInput, addButton);
  wrap.append(addRow);

  if (data.available) {
    wrap.append(
      el(
        'p',
        'card-note',
        data.youtubeNote ||
          'На сайтах вроде YouTube реклама идёт с того же домена, что и видео, поэтому иногда она не блокируется.',
      ),
    );
  }

  return wrap;
}

function settingsPerformanceCard(data) {
  const card = settingsCard(
    'Память и вкладки',
    'Спящие вкладки освобождают память. Формы, вкладки со звуком и активные загрузки не замораживаются.',
    'card-memory',
  );
  const row = el('div', 'setting-row');
  const label = el('div', 'setting-label');
  label.append(el('strong', null, 'Заморозка неактивных вкладок'));
  label.append(el('span', null, 'Когда освобождать память фоновых вкладок'));
  const select = el('select', 'select');
  for (const [value, text] of [
    [-1, 'Сразу после переключения'],
    [0, 'Никогда'],
    [5, 'Через 5 минут'],
    [10, 'Через 10 минут'],
    [30, 'Через 30 минут'],
    [60, 'Через час'],
  ]) {
    const option = document.createElement('option');
    option.value = String(value);
    option.textContent = text;
    select.append(option);
  }
  select.value = String(
    Number.isFinite(Number(data.tabFreezeMinutes)) ? Number(data.tabFreezeMinutes) : 10,
  );
  select.addEventListener('change', async () => {
    select.disabled = true;
    try {
      const next = await api.setFreezeSettings({ tabFreezeMinutes: Number(select.value) });
      app.pageData.tabFreezeMinutes = next.tabFreezeMinutes;
      showToast(
        next.tabFreezeMinutes === 0
          ? 'Автоматическая заморозка выключена'
          : 'Настройка заморозки сохранена',
      );
    } catch (error) {
      select.value = String(data.tabFreezeMinutes);
      showToast(error.message, 'error');
    } finally {
      select.disabled = false;
    }
  });
  row.append(label, select);
  card.append(row);

  const pinRow = el('div', 'setting-row');
  const pinLabel = el('div', 'setting-label');
  pinLabel.append(el('strong', null, 'Замораживать закреплённые вкладки'));
  pinLabel.append(el('span', null, 'По умолчанию закреплённые вкладки остаются активными'));
  const pinToggle = el('label', 'switch');
  const pinInput = document.createElement('input');
  pinInput.type = 'checkbox';
  pinInput.checked = Boolean(data.freezePinnedTabs);
  const pinTrack = el('span', 'switch-track');
  pinToggle.append(pinInput, pinTrack);
  pinInput.addEventListener('change', async () => {
    pinInput.disabled = true;
    try {
      const next = await api.setFreezeSettings({ freezePinnedTabs: pinInput.checked });
      app.pageData.freezePinnedTabs = next.freezePinnedTabs;
    } catch (error) {
      pinInput.checked = !pinInput.checked;
      showToast(error.message, 'error');
    } finally {
      pinInput.disabled = false;
    }
  });
  pinRow.append(pinLabel, pinToggle);
  card.append(pinRow);

  const whitelist = el('div', 'field-block');
  whitelist.append(el('strong', null, 'Не замораживать сайты'));
  whitelist.append(
    el(
      'span',
      'field-note',
      'По одному адресу в строке. Поддомены указанного сайта тоже не замораживаются.',
    ),
  );
  const textarea = el('textarea', 'text-input settings-textarea');
  textarea.rows = 3;
  textarea.spellcheck = false;
  textarea.placeholder = 'example.com';
  textarea.value = (Array.isArray(data.freezeWhitelist) ? data.freezeWhitelist : []).join('\n');
  const actions = el('div', 'panel-actions');
  const save = el('button', 'btn btn-secondary', 'Сохранить список');
  save.type = 'button';
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const values = textarea.value
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean);
      const next = await api.setFreezeSettings({ freezeWhitelist: values });
      app.pageData.freezeWhitelist = next.freezeWhitelist;
      textarea.value = next.freezeWhitelist.join('\n');
      showToast('Список сайтов сохранён');
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      save.disabled = false;
    }
  });
  actions.append(save);
  whitelist.append(textarea, actions);
  card.append(whitelist);
  return card;
}

const CHROME_PALETTE_LABELS = (window.CerberusAppearance && window.CerberusAppearance.COLOR_TOKEN_LABELS) || {};

function chromePaletteById(data, id) {
  return (data.palettes || []).find((item) => item.id === id) || null;
}

function chromeThemeById(data, id) {
  return (data.themes || []).find((item) => item.id === id) || null;
}

function chromeActivePalette(data) {
  const value = data.palette || data.customTheme || 'cerberus';
  return window.CerberusAppearance.normalizePaletteId(value);
}

function chromePaletteTokens(data, id, dark) {
  const builtin = chromePaletteById(data, id);
  if (builtin) {
    return { ...(dark ? builtin.dark : builtin.light) };
  }
  const theme = chromeThemeById(data, id);
  if (theme) {
    return { ...(theme.schemaVersion === 2 ? theme.tokens : dark ? theme.dark : theme.light) };
  }
  const fallback = chromePaletteById(data, 'cerberus');
  return { ...(dark ? fallback.dark : fallback.light) };
}

function chromePaletteDark(data, id) {
  const theme = chromeThemeById(data, id);
  if (theme && theme.schemaVersion === 2) {
    return theme.dark === true;
  }
  if (typeof data.dark === 'boolean') {
    return data.dark;
  }
  return document.documentElement.dataset.theme === 'dark';
}

function palettePreviewNode(data, id) {
  const tokens = chromePaletteTokens(data, id, chromePaletteDark(data, id));
  const preview = el('span', 'palette-preview');
  preview.style.background = tokens.bg;
  preview.style.borderColor = tokens.border;
  preview.style.color = tokens.text;
  const bar = el('span', 'palette-preview-bar');
  bar.style.background = tokens.surface;
  bar.style.color = tokens.text;
  const pill = el('span', 'palette-preview-pill');
  pill.style.background = tokens.accent;
  bar.append(pill);
  const body = el('span', 'palette-preview-body');
  for (const color of [
    tokens.bg,
    tokens['chrome-bg'],
    tokens['surface-2'],
    tokens.surface,
    tokens.accent,
    tokens.text,
  ].filter(Boolean)) {
    const dot = el('span', 'palette-swatch');
    dot.style.background = color;
    body.append(dot);
  }
  preview.append(bar, body);
  return preview;
}

async function chooseChromePalette(id) {
  try {
    await api.setPalette(id);
    await syncThemeState();
    showToast('Палитра применена');
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function settingsPaletteBlock(data) {
  const block = el('div', 'field-block theme-block appearance-section');
  const headings = el('div', 'appearance-headings');
  headings.append(el('strong', null, 'Палитра'));
  headings.append(
    el(
      'span',
      'field-note',
      'Палитра сразу применяется ко всем окнам и профилям. Свои палитры хранятся в папке данных.',
    ),
  );
  const grid = el('div', 'palette-grid');
  const active = chromeActivePalette(data);
  const items = [
    ...(data.palettes || []).map((item) => ({
      id: item.id,
      label: item.label,
      description: item.description,
      builtin: true,
    })),
    ...(data.themes || []).map((item) => ({
      id: item.id,
      label: item.name,
      description:
        item.schemaVersion === 2
          ? item.dark
            ? 'Своя тёмная палитра.'
            : 'Своя светлая палитра.'
          : 'Своя палитра со светлым и тёмным наборами.',
      builtin: false,
    })),
  ];
  for (const item of items) {
    const card = el('button', `palette-card${item.id === active ? ' is-active' : ''}`);
    card.type = 'button';
    card.dataset.palette = item.id;
    const title = el('span', 'palette-card-title');
    title.append(el('strong', null, item.label));
    if (!item.builtin) {
      title.append(el('span', 'palette-badge', 'Своя'));
    }
    card.append(palettePreviewNode(data, item.id), title, el('span', 'palette-card-note', item.description));
    card.addEventListener('click', () => chooseChromePalette(item.id));
    grid.append(card);
  }
  block.append(grid);

  const customActive = !window.CerberusAppearance.isBuiltinPalette(active);
  const actions = el('div', 'panel-actions appearance-actions theme-actions');
  const createButton = el('button', 'btn btn-secondary', 'Создать');
  createButton.type = 'button';
  createButton.addEventListener('click', () =>
    openThemeEditor(
      data,
      window.CerberusAppearance.isBuiltinPalette(active) ? active : 'cerberus',
      true,
    ),
  );
  const editButton = el('button', 'btn btn-secondary', 'Изменить');
  editButton.type = 'button';
  editButton.disabled = !customActive;
  editButton.addEventListener('click', () => openThemeEditor(data, active, false));
  const importButton = el('button', 'btn btn-secondary', 'Импорт');
  importButton.type = 'button';
  importButton.addEventListener('click', async () => {
    importButton.disabled = true;
    try {
      const theme = await api.importTheme();
      if (theme) {
        await syncThemeState();
        showToast(`Палитра «${theme.name}» импортирована`);
      }
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      importButton.disabled = false;
    }
  });
  const exportButton = el('button', 'btn btn-secondary', 'Экспорт');
  exportButton.type = 'button';
  exportButton.disabled = !customActive;
  exportButton.addEventListener('click', async () => {
    exportButton.disabled = true;
    try {
      const file = await api.exportTheme(active);
      if (file) {
        showToast('Файл палитры сохранён');
      }
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      exportButton.disabled = !customActive;
    }
  });
  const deleteButton = el('button', 'btn btn-secondary', 'Удалить');
  deleteButton.type = 'button';
  deleteButton.disabled = !customActive;
  deleteButton.addEventListener('click', async () => {
    const theme = chromeThemeById(data, active);
    if (!theme) {
      return;
    }
    const confirmed = await confirmAction({
      title: 'Удалить свою палитру?',
      message: `Палитра «${theme.name}» будет удалена из папки данных.`,
      detail: 'Интерфейс вернётся к палитре Cerberus. Остальные настройки не изменятся.',
      confirmLabel: 'Удалить',
    });
    if (!confirmed) {
      return;
    }
    deleteButton.disabled = true;
    try {
      await api.deleteTheme(theme.id);
      await syncThemeState();
      showToast('Палитра удалена');
    } catch (error) {
      deleteButton.disabled = false;
      showToast(error.message, 'error');
    }
  });
  actions.append(createButton, editButton, importButton, exportButton, deleteButton);
  const head = el('div', 'appearance-head');
  head.append(headings, actions);
  block.prepend(head);
  return block;
}

function openThemeEditor(data, requestedId, forceNew) {
  const activeId =
    requestedId && !window.CerberusAppearance.isBuiltinPalette(requestedId)
      ? requestedId
      : chromeActivePalette(data);
  const existing = forceNew ? null : chromeThemeById(data, activeId);
  const builtin = forceNew ? null : chromePaletteById(data, activeId);
  const baseId =
    existing?.base ||
    (builtin
      ? builtin.id
      : window.CerberusAppearance.isBuiltinPalette(activeId)
        ? activeId
        : 'cerberus');
  const dark = existing ? chromePaletteDark(data, existing.id) : chromePaletteDark(data, baseId);
  const draft = {
    id: existing ? existing.id : '',
    name: existing ? existing.name : 'Своя палитра',
    base: baseId,
    dark,
    tokens: chromePaletteTokens(data, existing ? existing.id : baseId, dark),
  };
  const shell = createModalShell({
    title: existing ? 'Редактор палитры' : 'Новая палитра',
    subtitle: 'Изменения сразу видны в браузере. Сохранение применит палитру ко всем окнам.',
    width: 'min(820px, calc(100vw - 40px))',
  });
  shell.onClose = () => applyTheme();

  const nameRow = el('div', 'setting-row');
  const nameLabel = el('div', 'setting-label');
  nameLabel.append(el('strong', null, 'Название'));
  nameLabel.append(el('span', null, 'Так палитра будет называться в списке'));
  const nameInput = el('input', 'text-input theme-name');
  nameInput.type = 'text';
  nameInput.maxLength = 60;
  nameInput.value = draft.name;
  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value;
  });
  nameRow.append(nameLabel, nameInput);
  shell.body.append(nameRow);

  const presetRow = el('div', 'setting-row');
  const presetLabel = el('div', 'setting-label');
  presetLabel.append(el('strong', null, 'Основа'));
  presetLabel.append(el('span', null, 'Набор цветов, с которого начинается палитра'));
  const presetSelect = el('select', 'select');
  for (const preset of data.palettes || []) {
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = preset.label;
    presetSelect.append(option);
  }
  presetSelect.value = draft.base;
  const presetControls = el('div', 'preset-controls');
  presetControls.append(presetSelect);
  presetRow.append(presetLabel, presetControls);
  shell.body.append(presetRow);

  const warning = el('p', 'theme-warning hidden');
  const groups = el('div', 'theme-editor-groups');
  shell.body.append(groups, warning);

  const inputs = new Map();
  for (const group of window.CerberusAppearance.COLOR_TOKEN_GROUPS) {
    const section = el('section', 'theme-editor-group');
    section.append(el('h3', null, group.label));
    const grid = el('div', 'theme-grid');
    for (const key of group.keys) {
      const field = el('label', 'theme-field');
      field.append(el('span', 'theme-field-label', CHROME_PALETTE_LABELS[key] || key));
      const controls = el('span', 'theme-field-controls');
      const picker = document.createElement('input');
      picker.type = 'color';
      picker.className = 'theme-color';
      const value = document.createElement('input');
      value.type = 'text';
      value.className = 'text-input theme-value';
      value.maxLength = 7;
      value.spellcheck = false;
      controls.append(picker, value);
      field.append(controls);
      grid.append(field);
      inputs.set(key, { picker, value });
    }
    section.append(grid);
    groups.append(section);
  }

  const syncWarning = () => {
    const palette = draft.tokens;
    const checks = [
      ['текст и фон', palette.text, palette.bg],
      ['текст и панели', palette.text, palette.surface],
      ['текст панели', palette['toolbar-text'], palette.toolbar],
      ['текст вкладок', palette['tab-text'], palette.tab],
      ['текст на акценте', palette['on-accent'], palette.accent],
      ['текст на ошибках', palette['on-danger'], palette.danger],
    ].map(([label, foreground, background]) => ({
      label,
      ratio: catalog.contrastRatio(foreground, background),
    }));
    const low = checks.filter((item) => item.ratio < 4.5);
    warning.classList.toggle('hidden', low.length === 0);
    if (low.length > 0) {
      const list = low
        .sort((left, right) => left.ratio - right.ratio)
        .map((item) => `${item.label} ${item.ratio.toFixed(1)}:1`)
        .join(', ');
      warning.textContent = `Низкий контраст: ${list}. Для основного текста рекомендуется не ниже 4.5:1.`;
    }
  };

  const paint = () => {
    for (const [key, pair] of inputs) {
      const color = draft.tokens[key] || '#000000';
      pair.picker.value = color;
      pair.value.value = color;
    }
  };

  const preview = () => {
    catalog.applyTokens(document.documentElement, draft.tokens);
    document.documentElement.dataset.theme = draft.dark ? 'dark' : 'light';
    syncWarning();
  };

  const setColor = (key, value, source) => {
    const normalized = String(value || '').trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(normalized)) {
      return false;
    }
    draft.tokens[key] = normalized;
    const pair = inputs.get(key);
    if (pair) {
      if (source !== pair.picker) {
        pair.picker.value = normalized;
      }
      if (source !== pair.value) {
        pair.value.value = normalized;
      }
    }
    preview();
    return true;
  };

  for (const [key, pair] of inputs) {
    pair.picker.addEventListener('input', () => setColor(key, pair.picker.value, pair.picker));
    pair.value.addEventListener('input', () => {
      if (/^#[0-9a-f]{6}$/i.test(pair.value.value.trim())) {
        setColor(key, pair.value.value, pair.value);
      }
    });
    pair.value.addEventListener('blur', () => {
      if (!setColor(key, pair.value.value, pair.value)) {
        pair.value.value = draft.tokens[key];
      }
    });
  }

  const usePreset = () => {
    draft.tokens = chromePaletteTokens(data, draft.base, draft.dark);
    paint();
    preview();
  };
  presetSelect.addEventListener('change', () => {
    draft.base = presetSelect.value;
    usePreset();
  });
  paint();
  preview();

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const reset = el('button', 'btn btn-secondary', 'Сбросить к набору');
  reset.type = 'button';
  reset.addEventListener('click', usePreset);
  const save = el('button', 'btn btn-primary', 'Сохранить палитру');
  save.type = 'button';
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const saved = await api.saveTheme({
        id: draft.id || undefined,
        name: draft.name.trim() || 'Своя палитра',
        base: draft.base,
        dark: draft.dark,
        tokens: draft.tokens,
      });
      shell.onClose = null;
      shell.close();
      await syncThemeState();
      showToast(`Палитра «${saved.name}» сохранена`);
    } catch (error) {
      save.disabled = false;
      showToast(error.message, 'error');
    }
  });
  shell.foot.append(cancel, reset, save);
}

function settingsAppearanceCard(data) {
  const card = settingsCard(
    'Оформление',
    'Палитра, набор иконок и анимации применяются ко всем окнам и профилям.',
    'card-appearance',
  );
  card.append(settingsPaletteBlock(data));

  const iconSection = el('section', 'appearance-section appearance-icons');
  const packHead = el('div', 'appearance-head');
  const packHeadings = el('div', 'appearance-headings');
  packHeadings.append(el('strong', null, 'Набор иконок'));
  packHeadings.append(
    el('span', 'field-note', 'Пять встроенных стиля и свои наборы с частичными переопределениями.'),
  );
  const packActions = el('div', 'panel-actions appearance-actions');

  const iconGrid = el('div', 'pack-grid');
  const activePack = data.iconPack || data.iconPackData?.id || 'line';
  for (const pack of data.iconPacks || []) {
    const item = el('button', `pack-card${pack.id === activePack ? ' is-active' : ''}`);
    item.type = 'button';
    const preview = el('span', 'pack-preview');
    for (const name of ['search', 'settings', 'folder', 'close']) {
      const slot = el('span', 'pack-icon');
      slot.innerHTML = Icons.svgForPack(pack.base || pack.id, name, 18);
      preview.append(slot);
    }
    const title = el('span', 'palette-card-title');
    title.append(el('strong', null, pack.label));
    if (!pack.builtin) {
      title.append(el('span', 'palette-badge', 'Свой'));
    }
    item.append(preview, title, el('span', 'pack-note', pack.description));
    item.addEventListener('click', async () => {
      try {
        await api.setIconPack(pack.id);
        await syncThemeState();
        showToast(`Набор иконок: ${pack.label}`);
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
    iconGrid.append(item);
  }
  iconSection.append(iconGrid);

  const importPack = el('button', 'btn btn-secondary', 'Импорт набора');
  importPack.type = 'button';
  importPack.addEventListener('click', async () => {
    importPack.disabled = true;
    try {
      const pack = await api.importIconPack();
      if (pack) {
        await syncThemeState();
        showToast(`Набор «${pack.name}» импортирован`);
      }
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      importPack.disabled = false;
    }
  });
  const exportPack = el('button', 'btn btn-secondary', 'Экспорт набора');
  exportPack.type = 'button';
  const customPack = (data.iconPacks || []).find(
    (item) => item.id === activePack && !item.builtin,
  );
  exportPack.disabled = !(data.iconPacks || []).some((item) => item.id === activePack);
  exportPack.addEventListener('click', async () => {
    exportPack.disabled = true;
    try {
      const file = await api.exportIconPack(activePack);
      if (file) {
        showToast('Файл набора иконок сохранён');
      }
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      exportPack.disabled = false;
    }
  });
  const deletePack = el('button', 'btn btn-secondary', 'Удалить набор');
  deletePack.type = 'button';
  deletePack.disabled = !customPack;
  deletePack.addEventListener('click', async () => {
    if (!customPack) {
      return;
    }
    const confirmed = await confirmAction({
      title: 'Удалить свой набор иконок?',
      message: `Набор «${customPack.label}» будет удалён из папки данных.`,
      detail: 'Интерфейс вернётся к набору Google Material. Палитра не изменится.',
      confirmLabel: 'Удалить',
    });
    if (!confirmed) {
      return;
    }
    try {
      await api.deleteIconPack(customPack.id);
      await syncThemeState();
      showToast('Набор иконок удалён');
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
  packActions.append(importPack, exportPack, deletePack);
  packHead.append(packHeadings, packActions);
  iconSection.prepend(packHead);

  const iconRow = el('div', 'setting-row');
  const iconLabel = el('div', 'setting-label');
  iconLabel.append(el('strong', null, 'Размер иконок'));
  iconLabel.append(el('span', null, 'Крупные иконки удобнее на экранах с высоким разрешением'));
  const iconSelect = el('select', 'select');
  for (const scale of catalog.UI_ICON_SCALES) {
    const option = document.createElement('option');
    option.value = scale.id;
    option.textContent = scale.label;
    iconSelect.append(option);
  }
  iconSelect.value = data.iconScale || 'normal';
  iconSelect.addEventListener('change', async () => {
    iconSelect.disabled = true;
    try {
      await api.setAppearance({ iconScale: iconSelect.value });
      await syncThemeState();
      hydrateIcons();
      renderTabs(app.data);
      renderToolbar(app.data);
      renderPageBody();
    } catch (error) {
      iconSelect.value = data.iconScale || 'normal';
      showToast(error.message, 'error');
    } finally {
      iconSelect.disabled = false;
    }
  });
  iconRow.append(iconLabel, iconSelect);

  const animationRow = el('div', 'setting-row');
  const animationLabel = el('div', 'setting-label');
  animationLabel.append(el('strong', null, 'Анимации'));
  animationLabel.append(el('span', null, 'Плавные переходы и подсветка'));
  const animationToggle = el('label', 'switch');
  const animationInput = document.createElement('input');
  animationInput.type = 'checkbox';
  animationInput.checked = data.animations !== false;
  const animationTrack = el('span', 'switch-track');
  animationToggle.append(animationInput, animationTrack);
  animationInput.addEventListener('change', async () => {
    animationInput.disabled = true;
    try {
      await api.setAppearance({ animations: animationInput.checked });
      app.data.animations = animationInput.checked;
      app.pageData.animations = animationInput.checked;
      applyTheme();
    } catch (error) {
      animationInput.checked = !animationInput.checked;
      showToast(error.message, 'error');
    } finally {
      animationInput.disabled = false;
    }
  });
  animationRow.append(animationLabel, animationToggle);

  const appearanceOptions = el('div', 'appearance-options');
  appearanceOptions.append(iconRow, animationRow);
  iconSection.append(appearanceOptions);
  card.append(iconSection);
  return card;
}

function settingsDataCard(data) {
  const card = settingsCard('Данные', null, 'card-data');
  const path = el('div', 'data-path', data.dataPath);
  path.title = data.dataPath;
  card.append(path);
  const actions = el('div', 'panel-actions');
  const open = el('button', 'btn btn-secondary', 'Открыть папку данных');
  open.type = 'button';
  open.addEventListener('click', () => {
    api.openDataFolder().catch((error) => showToast(error.message, 'error'));
  });
  actions.append(open);
  card.append(actions);
  card.append(
    el(
      'p',
      'card-note',
      'Для резервной копии закройте браузер и скопируйте весь каталог данных. Профили и сессии хранятся только на этом компьютере.',
    ),
  );
  return card;
}

function settingsSecurityCard() {
  const card = settingsCard('Безопасность');
  const list = el('ul', 'plain-list');
  for (const text of [
    'Сайты изолированы друг от друга.',
    'Защищённое соединение проверяется автоматически.',
    'Страницы не получают доступ к файлам и настройкам браузера.',
    'Разрешения и cookies хранятся отдельно для каждого профиля.',
  ]) {
    list.append(el('li', null, text));
  }
  card.append(list);
  return card;
}

function renderBurn(content, data) {
  const profile = data.profile;
  const fireproofSites = Array.isArray(data.fireproofSites) ? data.fireproofSites : [];
  const tabsCount = app.data?.tabs?.length || 0;

  const burnCard = settingsCard(
    'Сжечь данные за период',
    'История удалится за выбранный период. Cookies, кэш и данные сайтов удалятся полностью. Пароли и закладки останутся.',
  );
  if (profile.type === 'burn') {
    const status = el('div', 'modal-warning');
    status.append(iconNode('fire', 17));
    status.append(
      el(
        'span',
        null,
        'Это сгорающий профиль. История, cookies и кэш удалятся при закрытии профиля.',
      ),
    );
    burnCard.append(status);
  }
  const periods = [
    ['15m', '15 минут'],
    ['1h', 'Час'],
    ['24h', '24 часа'],
    ['all', 'Всё время'],
  ];
  let period = profile.type === 'burn' ? 'all' : '1h';
  const segmented = el('div', 'segmented burn-period');
  const periodButtons = new Map();
  for (const [value, label] of periods) {
    const button = el('button', value === period ? 'is-active' : null, label);
    button.type = 'button';
    button.addEventListener('click', () => {
      period = value;
      for (const [id, node] of periodButtons) {
        node.classList.toggle('is-active', id === value);
      }
    });
    periodButtons.set(value, button);
    segmented.append(button);
  }
  const controls = el('div', 'burn-controls');
  controls.append(segmented);
  const burnButton = el('button', 'btn btn-danger', 'Сжечь');
  burnButton.type = 'button';
  burnButton.addEventListener('click', async () => {
    const label = periods.find(([value]) => value === period)?.[1] || '';
    const confirmed = await confirmAction({
      title: 'Сжечь данные за период',
      message: `История удалится за период: ${label.toLowerCase()}. Cookies, кэш и данные сайтов удалятся полностью. Пароли и закладки останутся.`,
      detail: `Будет закрыто вкладок: ${tabsCount}. Огнеупорные сайты не затронуты.`,
      confirmLabel: 'Сжечь',
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    burnButton.disabled = true;
    try {
      await api.burnData(period);
      if (elements.burnBtn) {
        elements.burnBtn.classList.add('is-burning');
        setTimeout(() => elements.burnBtn.classList.remove('is-burning'), 650);
      }
    } catch (error) {
      showToast(error.message, 'error');
      burnButton.disabled = false;
    }
  });
  controls.append(burnButton);
  burnCard.append(controls);
  burnCard.append(
    el(
      'p',
      'card-note burn-note',
      `Будет закрыто вкладок: ${tabsCount}. Огнеупорные сайты сохранят вход.`,
    ),
  );
  content.append(burnCard);

  const fireproofCard = settingsCard(
    'Огнеупорные сайты',
    'Cookies и вход на этих сайтах сохраняются при сжигании и закрытии сгорающего профиля.',
  );
  if (fireproofSites.length === 0) {
    fireproofCard.append(el('p', 'card-note', 'Огнеупорных сайтов пока нет.'));
  } else {
    const search = el('div', 'list-search');
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.placeholder = 'Поиск по огнеупорным сайтам';
    searchInput.autocomplete = 'off';
    searchInput.spellcheck = false;
    searchInput.setAttribute('aria-label', 'Поиск по огнеупорным сайтам');
    search.append(iconNode('search', 16), searchInput);
    fireproofCard.append(search);
    const list = el('div', 'list');
    const rows = [];
    for (const site of fireproofSites) {
      const row = el('div', 'fireproof-row');
      row.append(iconNode('shieldCheck', 16, 'list-icon'));
      const main = el('div', 'fireproof-main');
      main.append(el('span', 'fireproof-host', site));
      main.append(el('span', 'fireproof-note', 'Вход и cookies сохраняются'));
      row.append(main);
      row.append(
        iconButton('trash', 'Убрать из огнеупорных', async () => {
          const next = await api.removeFireproofSite(site);
          applyPageData(next);
          showToast('Сайт убран из огнеупорных');
        }, true),
      );
      rows.push({ row, text: site.toLowerCase() });
      list.append(row);
    }
    const notFound = el('p', 'card-note hidden', 'Сайты не найдены');
    searchInput.addEventListener('input', () => {
      const query = searchInput.value.trim().toLowerCase();
      let visible = 0;
      for (const item of rows) {
        const match = !query || item.text.includes(query);
        item.row.classList.toggle('hidden', !match);
        if (match) {
          visible += 1;
        }
      }
      notFound.classList.toggle('hidden', visible > 0);
    });
    fireproofCard.append(list, notFound);
  }

  const form = el('form', 'newtab-search');
  form.style.height = '40px';
  form.style.marginTop = '10px';
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'example.com';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Адрес огнеупорного сайта');
  const submit = el('button', 'btn btn-secondary', 'Добавить');
  submit.type = 'submit';
  form.append(iconNode('shield', 18), input, submit);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (!value) {
      input.focus();
      return;
    }
    submit.disabled = true;
    try {
      const next = await api.addFireproofSite(value);
      applyPageData(next);
      showToast('Сайт добавлен в огнеупорные');
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      submit.disabled = false;
    }
  });
  fireproofCard.append(form);
  content.append(fireproofCard);
}

function renderAbout(content, data) {
  const card = settingsCard('Cerberus');
  const summary = el('div', 'profile-summary');
  const mark = el('div', 'about-mark');
  mark.innerHTML = Icons.svg('logo', 52);
  const main = el('div', 'profile-summary-main');
  main.append(el('h3', null, `Cerberus ${data.versions?.app || ''}`));
  main.append(
    el('p', null, 'Браузер на Chromium с отдельными профилями, общими паролями и сгорающими сессиями.'),
  );
  summary.append(mark, main);
  card.append(summary);
  content.append(card);

  const grid = el('div', 'settings-grid');

  const components = settingsCard('Компоненты', 'Версии движка и оболочки.');
  const list = el('dl', 'version-list');
  const versions = data.versions || {};
  for (const [label, value] of [
    ['Cerberus', versions.app],
    ['Electron', versions.electron],
    ['Chromium', versions.chromium],
    ['Node', versions.node],
    ['V8', String(versions.v8 || '').split('-')[0]],
  ]) {
    list.append(el('dt', null, label), el('dd', null, value));
  }
  components.append(list);
  grid.append(components);

  const dataCard = settingsCard('Данные');
  const path = el('div', 'data-path', data.dataPath);
  path.title = data.dataPath;
  dataCard.append(path);
  const actions = el('div', 'panel-actions');
  const open = el('button', 'btn btn-secondary', 'Открыть папку данных');
  open.type = 'button';
  open.addEventListener('click', () => {
    api.openDataFolder().catch((error) => showToast(error.message, 'error'));
  });
  actions.append(open);
  dataCard.append(actions);
  grid.append(dataCard);

  const security = settingsCard('Безопасность');
  const securityList = el('ul', 'plain-list');
  for (const text of [
    'Сайты изолированы друг от друга.',
    'Страницы не получают доступ к файлам и настройкам браузера.',
    'Пароли хранятся в защищённом хранилище Windows.',
    'Огнеупорные сайты сохраняют вход при сжигании данных.',
  ]) {
    securityList.append(el('li', null, text));
  }
  security.append(securityList);
  grid.append(security);
  content.append(grid);
}

async function openPanel(page) {
  closeMenu();
  if (app.page === page) {
    await refreshPage();
    return;
  }
  app.pagePending = page;
  try {
    const data = await api.openPanel(page);
    if (app.pagePending !== page) {
      return;
    }
    app.pagePending = null;
    app.page = page;
    app.pageData = data;
    app.pageQuery = '';
    app.pageLoading = false;
    app.revealed.clear();
    renderSurface({ panel: page, isNewTab: false });
    renderPageShell();
    renderPageBody();
  } catch (error) {
    app.pagePending = null;
    showToast(error.message, 'error');
  }
}

async function openPasswordsForSite(site) {
  await openPanel('passwords');
  if (app.page !== 'passwords' || !site) {
    return;
  }
  app.pageQuery = site;
  renderPageShell();
  renderPageBody();
}

function autofillFocusables() {
  if (!elements.autofillPopup) {
    return [];
  }
  return [...elements.autofillPopup.querySelectorAll('button:not(:disabled)')];
}

function onAutofillKeydown(event) {
  if (!app.autofillOpen) {
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeAutofillPopup({ notify: true, focus: true });
    return;
  }
  if (event.key === 'Tab') {
    const focusables = autofillFocusables();
    if (focusables.length === 0) {
      return;
    }
    const index = focusables.indexOf(document.activeElement);
    const next = event.shiftKey
      ? index <= 0
        ? focusables.length - 1
        : index - 1
      : index < 0 || index === focusables.length - 1
        ? 0
        : index + 1;
    event.preventDefault();
    focusables[next].focus();
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    return;
  }
  const focusables = autofillFocusables();
  if (focusables.length === 0) {
    return;
  }
  const index = focusables.indexOf(document.activeElement);
  let next = index;
  if (event.key === 'Home') {
    next = 0;
  } else if (event.key === 'End') {
    next = focusables.length - 1;
  } else if (event.key === 'ArrowDown') {
    next = index < 0 ? 0 : (index + 1) % focusables.length;
  } else {
    next = index <= 0 ? focusables.length - 1 : index - 1;
  }
  event.preventDefault();
  focusables[next].focus();
}

function positionAutofillPopup(offer) {
  const popup = elements.autofillPopup;
  if (!popup) {
    return;
  }
  const margin = 10;
  const minHeight = 120;
  const maxAllowed = 360;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  popup.style.setProperty('--autofill-max-height', `${maxAllowed}px`);
  popup.style.visibility = 'hidden';
  popup.classList.remove('hidden');
  const rect = popup.getBoundingClientRect();
  const width = rect.width || 340;
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  let left = margin;
  let top = margin;
  let maxHeight = maxAllowed;
  const anchor = offer && offer.source === 'field' ? offer.anchor : null;
  if (
    anchor &&
    Number.isFinite(anchor.left) &&
    Number.isFinite(anchor.top) &&
    Number.isFinite(anchor.bottom)
  ) {
    const viewTop = Number.isFinite(anchor.viewTop) ? anchor.viewTop : 0;
    const spaceBelow = viewportHeight - anchor.bottom - margin;
    const spaceAbove = anchor.top - viewTop - margin;
    const placeBelow =
      spaceBelow >= Math.min(rect.height, 220) || spaceBelow >= spaceAbove;
    left = Math.min(Math.max(margin, anchor.left), maxLeft);
    if (placeBelow) {
      top = anchor.bottom + 6;
      maxHeight = Math.max(minHeight, Math.min(maxAllowed, spaceBelow));
    } else {
      maxHeight = Math.max(minHeight, Math.min(maxAllowed, spaceAbove));
      top = anchor.top - Math.min(rect.height, maxHeight) - 6;
    }
    const minTop = Math.max(margin, viewTop + 4);
    top = Math.max(minTop, Math.min(top, viewportHeight - margin - minHeight));
    maxHeight = Math.max(
      minHeight,
      Math.min(maxHeight, viewportHeight - top - margin),
    );
  } else {
    const button = elements.passwordBtn
      ? elements.passwordBtn.getBoundingClientRect()
      : null;
    if (button) {
      left = Math.min(Math.max(margin, button.right - width), maxLeft);
      top = button.bottom + 6;
      maxHeight = Math.max(
        minHeight,
        Math.min(maxAllowed, viewportHeight - top - margin),
      );
    }
  }
  popup.style.setProperty('--autofill-max-height', `${Math.round(maxHeight)}px`);
  popup.style.left = `${Math.round(left)}px`;
  popup.style.top = `${Math.round(top)}px`;
  popup.style.visibility = '';
}

function autofillAccountButton(account) {
  const button = el('button', 'autofill-account');
  button.type = 'button';
  button.setAttribute('role', 'option');
  button.setAttribute('aria-selected', 'false');
  button.dataset.accountId = account.id;
  const mark = el('span', 'autofill-account-mark');
  setIcon(mark, 'user', 16);
  const name = el('span', 'autofill-account-name', account.username);
  const key = el('span', 'autofill-account-key');
  setIcon(key, 'key', 14);
  button.append(mark, name, key);
  button.addEventListener('click', () => chooseAutofillAccount(account, button));
  return button;
}

function renderAutofillPopup(offer) {
  const popup = elements.autofillPopup;
  if (!popup) {
    return;
  }
  popup.replaceChildren();
  popup.tabIndex = -1;
  popup.setAttribute('aria-label', `Сохранённые аккаунты для ${offer.site || 'сайта'}`);
  const head = el('div', 'autofill-head');
  const heading = el('div', 'autofill-heading');
  heading.append(el('div', 'autofill-title', 'Выберите аккаунт'));
  heading.append(el('div', 'autofill-site', offer.site || ''));
  const close = el('button', 'autofill-close');
  close.type = 'button';
  close.title = 'Закрыть';
  close.setAttribute('aria-label', 'Закрыть');
  setIcon(close, 'close', 15);
  close.addEventListener('click', () =>
    closeAutofillPopup({ notify: true, focus: true }),
  );
  head.append(heading, close);
  const list = el('div', 'autofill-list');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Сохранённые аккаунты');
  const buttons = [];
  for (const account of offer.accounts) {
    const button = autofillAccountButton(account);
    list.append(button);
    buttons.push(button);
  }
  const foot = el('div', 'autofill-foot');
  const manage = el('button', 'autofill-manage', 'Все пароли');
  manage.type = 'button';
  manage.addEventListener('click', () => {
    const site = offer.site;
    closeAutofillPopup({ notify: true, focus: false });
    openPasswordsForSite(site).catch((error) => showToast(error.message, 'error'));
  });
  const cancel = el('button', 'autofill-cancel', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', () =>
    closeAutofillPopup({ notify: true, focus: true }),
  );
  foot.append(manage, cancel);
  popup.append(head, list, foot);
  app.autofillButtons = buttons;
}

async function showAutofillOffer(offer) {
  if (
    !offer ||
    typeof offer.requestId !== 'string' ||
    !Array.isArray(offer.accounts) ||
    offer.accounts.length === 0
  ) {
    return;
  }
  if (app.modalClose) {
    api.cancelAutofill(offer.requestId, { focus: false }).catch(() => {});
    return;
  }
  closeMenu();
  closeExtensionsMenu();
  closeSuggestions();
  app.autofill = offer;
  app.autofillBusy = false;
  renderAutofillPopup(offer);
  if (!app.autofillOverlay) {
    app.autofillOverlay = beginOverlay();
  }
  await app.autofillOverlay;
  if (!app.autofill || app.autofill.requestId !== offer.requestId) {
    return;
  }
  elements.autofillPopup.classList.remove('hidden');
  app.autofillOpen = true;
  positionAutofillPopup(offer);
  requestAnimationFrame(() => {
    if (!app.autofill || app.autofill.requestId !== offer.requestId) {
      return;
    }
    const first = app.autofillButtons[0];
    if (first) {
      first.focus();
    } else {
      elements.autofillPopup.focus();
    }
  });
}

function closeAutofillPopup({ notify = true, focus = false } = {}) {
  const offer = app.autofill;
  if (!offer && !app.autofillOpen && !app.autofillOverlay) {
    return;
  }
  const requestId = offer ? offer.requestId : null;
  const source = offer ? offer.source : '';
  app.autofill = null;
  app.autofillOpen = false;
  app.autofillOverlay = null;
  app.autofillButtons = [];
  app.autofillBusy = false;
  if (elements.autofillPopup) {
    elements.autofillPopup.classList.add('hidden');
    elements.autofillPopup.replaceChildren();
    elements.autofillPopup.style.visibility = '';
  }
  endOverlay();
  if (notify && requestId) {
    api
      .cancelAutofill(requestId, { focus: Boolean(focus && source === 'field') })
      .catch(() => {});
  }
  if (!focus) {
    return;
  }
  if (source === 'toolbar') {
    elements.passwordBtn.focus();
  } else if (source === 'field' && !notify) {
    api.focusAutofillPage().catch(() => {});
  }
}

async function chooseAutofillAccount(account, button) {
  const offer = app.autofill;
  if (!offer || !account || app.autofillBusy) {
    return;
  }
  app.autofillBusy = true;
  if (button) {
    button.disabled = true;
  }
  try {
    await api.chooseAutofillAccount(offer.requestId, account.id);
    closeAutofillPopup({ notify: false, focus: false });
    api.focusAutofillPage().catch(() => {});
  } catch (error) {
    app.autofillBusy = false;
    if (button) {
      button.disabled = false;
    }
    showToast(error.message, 'error');
    closeAutofillPopup({ notify: false, focus: true });
  }
}

async function requestAutofillFromToolbar() {
  if (app.autofillOpen) {
    closeAutofillPopup({ notify: true, focus: true });
    return;
  }
  if (app.autofillToolbarPending) {
    return;
  }
  app.autofillToolbarPending = true;
  const fallbackSite = siteHostOf((app.data && app.data.url) || '');
  try {
    const result = await api.openAutofill();
    if (result && result.shown) {
      return;
    }
    await openPasswordsForSite(result && result.site ? result.site : fallbackSite);
  } catch (error) {
    showToast(error.message, 'error');
    await openPasswordsForSite(fallbackSite).catch((openError) =>
      showToast(openError.message, 'error'),
    );
  } finally {
    app.autofillToolbarPending = false;
  }
}

async function refreshPage(options) {
  const page = app.page;
  if (!page || app.pageLoading) {
    return;
  }
  const preserveScroll = Boolean(options && options.preserveScroll);
  const scrollTop = preserveScroll && elements.pageBody ? elements.pageBody.scrollTop : null;
  app.pageLoading = true;
  try {
    const data = await api.panelData(page, app.pageQuery);
    if (app.page !== page) {
      return;
    }
    app.pageData = data;
    renderPageBody();
    if (preserveScroll && elements.pageBody && scrollTop !== null) {
      elements.pageBody.scrollTop = scrollTop;
    }
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    if (app.page === page) {
      app.pageLoading = false;
    }
  }
}

function closePage() {
  if (!app.page && !app.pagePending) {
    return;
  }
  api.closePanel().catch((error) => showToast(error.message, 'error'));
}

function syncPage(data) {
  const next = data.panel || null;
  if (next === app.page) {
    if (next === 'downloads') {
      scheduleDownloadsRefresh();
    } else if (next && !app.pageData && !app.pageLoading) {
      renderPageShell();
      renderPageLoading();
      refreshPage();
    }
    return;
  }
  app.page = next;
  app.pagePending = null;
  app.pageData = null;
  app.pageQuery = '';
  app.pageLoading = false;
  app.revealed.clear();
  if (app.pageSearchTimer) {
    clearTimeout(app.pageSearchTimer);
    app.pageSearchTimer = null;
  }
  if (next) {
    renderPageShell();
    renderPageLoading();
    refreshPage();
  }
}

function scheduleDownloadsRefresh() {
  if (app.page !== 'downloads' || app.pageRefreshTimer) {
    return;
  }
  app.pageRefreshTimer = setTimeout(async () => {
    app.pageRefreshTimer = null;
    if (app.page !== 'downloads') {
      return;
    }
    try {
      const data = await api.panelData('downloads', '');
      if (app.page === 'downloads') {
        app.pageData = data;
        renderPageBody();
      }
    } catch {
      // Обновление прогресса не должно мешать работе.
    }
  }, 450);
}

function update(data) {
  const firstState = !app.data;
  const tabChanged = Boolean(app.data && data.activeTabId !== app.data.activeTabId);
  const locationChanged = Boolean(
    app.data && (data.url !== app.data.url || data.panel !== app.data.panel),
  );
  const appearanceChanged = Boolean(
    app.data &&
      ['palette', 'iconPack', 'iconScale', 'animations', 'tabIcons'].some(
        (key) => app.data[key] !== data[key],
      ),
  );
  if (
    app.findOpen &&
    (data.panel || data.activeTabId !== app.findTabId)
  ) {
    closeFindBar();
  }
  if ((firstState && data.panel) || tabChanged || locationChanged) {
    closeMenu();
    closeExtensionsMenu();
    closeModal();
    closeAutofillPopup({ notify: false, focus: false });
    closeSuggestions();
  }
  app.data = data;
  applyTheme();
  updateWindowControls?.(data.maximized);
  renderTabs(data);
  renderToolbar(data, tabChanged);
  renderBookmarksBar(data);
  syncPage(data);
  renderSurface(data);
  if (appearanceChanged) {
    hydrateIcons();
    if (app.page === 'settings') {
      refreshPage();
    }
  }
  if (data.isNewTab && !data.panel) {
    renderNewTab(data);
  }
  if (data.isNewTab && !data.panel && (tabChanged || firstState)) {
    requestAnimationFrame(focusAddress);
  }
}

function menuItem({ icon, label, shortcut, badge, danger, action }) {
  const button = el('button', `menu-item${danger ? ' danger' : ''}`);
  button.type = 'button';
  button.setAttribute('role', 'menuitem');
  button.append(iconNode(icon, 16, 'menu-icon'));
  button.append(el('span', 'menu-label', label));
  if (badge) {
    button.append(el('span', 'menu-badge', String(badge)));
  }
  if (shortcut) {
    button.append(el('span', 'menu-shortcut', shortcut));
  }
  button.addEventListener('click', () => {
    closeMenu();
    Promise.resolve(action()).catch((error) => showToast(error.message, 'error'));
  });
  return button;
}

function buildMenu() {
  const data = app.data;
  if (!data) {
    return [];
  }
  const items = [];
  items.push(
    menuItem({
      icon: 'plus',
      label: 'Новая вкладка',
      shortcut: 'Ctrl+T',
      action: () => api.newTab(),
    }),
    menuItem({
      icon: 'window',
      label: 'Новое окно',
      shortcut: 'Ctrl+N',
      action: () => api.newWindow(),
    }),
  );
  if (data.closedTabsCount > 0) {
    items.push(
      menuItem({
        icon: 'history',
        label: 'Восстановить закрытую вкладку',
        shortcut: 'Ctrl+Shift+T',
        action: () => api.reopenClosedTab(),
      }),
    );
  }
  items.push({ separator: true });
  items.push(
    menuItem({
      icon: 'key',
      label: 'Пароли',
      shortcut: 'Ctrl+Shift+P',
      action: () => openPanel('passwords'),
    }),
    menuItem({
      icon: 'history',
      label: 'История',
      shortcut: 'Ctrl+H',
      action: () => openPanel('history'),
    }),
    menuItem({
      icon: 'download',
      label: 'Загрузки',
      shortcut: 'Ctrl+J',
      badge: data.downloadsActive || 0,
      action: () => openPanel('downloads'),
    }),
    menuItem({
      icon: 'bookmark',
      label: 'Закладки',
      shortcut: 'Ctrl+Shift+O',
      action: () => openPanel('bookmarks'),
    }),
    menuItem({
      icon: 'puzzle',
      label: 'Расширения',
      shortcut: 'Ctrl+Shift+E',
      action: () => openPanel('extensions'),
    }),
  );
  items.push({ separator: true });
  items.push(
    menuItem({
      icon: 'fire',
      label: 'Сжечь данные',
      shortcut: 'Ctrl+Shift+Delete',
      danger: true,
      action: () => openPanel('burn'),
    }),
  );
  items.push({ separator: true });
  items.push(
    menuItem({
      icon: 'search',
      label: 'Найти на странице',
      shortcut: 'Ctrl+F',
      action: () => openFindBar(),
    }),
    menuItem({
      icon: 'file',
      label: 'Печать',
      shortcut: 'Ctrl+P',
      action: () => api.printPage().catch((error) => showToast(error.message, 'error')),
    }),
    menuItem({
      icon: 'plus',
      label: 'Увеличить',
      shortcut: 'Ctrl++',
      action: () => api.zoomPage('in').catch((error) => showToast(error.message, 'error')),
    }),
    menuItem({
      icon: 'minus',
      label: 'Уменьшить',
      shortcut: 'Ctrl+-',
      action: () => api.zoomPage('out').catch((error) => showToast(error.message, 'error')),
    }),
    menuItem({
      icon: 'reload',
      label: 'Обычный масштаб',
      shortcut: 'Ctrl+0',
      action: () => api.zoomPage('reset').catch((error) => showToast(error.message, 'error')),
    }),
    menuItem({
      icon: 'bookmark',
      label: 'Панель закладок',
      shortcut: 'Ctrl+Shift+B',
      badge: data.bookmarksBar ? 'Вкл' : '',
      action: () => api.toggleBookmarksBar().catch((error) => showToast(error.message, 'error')),
    }),
  );
  items.push({ separator: true });
  items.push(
    menuItem({
      icon: 'settings',
      label: 'Настройки',
      shortcut: 'Ctrl+,',
      action: () => openPanel('settings'),
    }),
    menuItem({
      icon: 'info',
      label: 'О программе',
      action: () => openPanel('about'),
    }),
  );
  items.push({ separator: true });
  items.push(
    menuItem({
      icon: 'user',
      label: 'Менеджер профилей',
      shortcut: 'Ctrl+Shift+M',
      action: () => api.openManager(),
    }),
    menuItem({
      icon: 'power',
      label: 'Закрыть профиль',
      action: async () => {
        const confirmed = await confirmAction({
          title: 'Закрыть профиль?',
          message: `Все окна профиля «${data.profile.name}» закроются.`,
          detail: data.profile.type === 'burn'
            ? 'Сгорающий профиль удалит историю, cookies и кэш. Огнеупорные сайты сохранят вход.'
            : 'Сессия сохранится и откроется при следующем запуске профиля.',
          confirmLabel: 'Закрыть профиль',
          danger: false,
        });
        if (confirmed) {
          await api.closeProfile();
        }
      },
    }),
  );
  items.push({ separator: true });
  items.push(
    menuItem({
      icon: 'power',
      label: 'Выйти из Cerberus',
      shortcut: 'Ctrl+Shift+Q',
      danger: true,
      action: async () => {
        const confirmed = await confirmAction({
          title: 'Выйти из Cerberus?',
          message: 'Все окна браузера будут закрыты.',
          detail: 'Открытые окна и вкладки сохранятся в сессиях профилей. Сгорающие профили удалят данные.',
          confirmLabel: 'Выйти',
          danger: true,
        });
        if (confirmed) {
          await api.quit();
        }
      },
    }),
  );
  return items;
}

function openMenu() {
  closeExtensionsMenu();
  const items = buildMenu();
  const popup = elements.menuPopup;
  popup.replaceChildren();
  for (const item of items) {
    if (item.separator) {
      popup.append(el('div', 'menu-separator'));
    } else {
      popup.append(item);
    }
  }
  const rect = elements.menuBtn.getBoundingClientRect();
  const width = 300;
  const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
  const top = rect.bottom + 6;
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
  popup.style.maxHeight = `${Math.max(160, window.innerHeight - top - 12)}px`;
  beginOverlay();
  popup.classList.remove('hidden');
  app.menuOpen = true;
  elements.menuBtn.classList.add('is-active');
}

function closeMenu() {
  if (!app.menuOpen) {
    return;
  }
  elements.menuPopup.classList.add('hidden');
  elements.menuBtn.classList.remove('is-active');
  app.menuOpen = false;
  endOverlay();
}

function toggleMenu() {
  if (app.menuOpen) {
    closeMenu();
  } else {
    openMenu();
  }
}

function createModalShell({ title, subtitle, width, onClose }) {
  closeModal();
  beginOverlay();
  const backdrop = el('div', 'modal-backdrop');
  const dialog = el('div', 'modal');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  if (width) {
    dialog.style.width = width;
  }
  const head = el('div', 'modal-head');
  const titleBox = el('div', 'modal-title');
  const heading = el('h2', null, title);
  heading.id = `modal-title-${Date.now()}`;
  dialog.setAttribute('aria-labelledby', heading.id);
  titleBox.append(heading);
  if (subtitle) {
    titleBox.append(el('p', null, subtitle));
  }
  const closeButton = el('button', 'icon-button');
  closeButton.type = 'button';
  closeButton.title = 'Закрыть';
  closeButton.setAttribute('aria-label', 'Закрыть');
  setIcon(closeButton, 'close', 17);
  head.append(titleBox, closeButton);
  const body = el('div', 'modal-body');
  const foot = el('div', 'modal-foot');
  dialog.append(head, body, foot);
  backdrop.append(dialog);

  const shell = {
    backdrop,
    dialog,
    body,
    foot,
    onClose: null,
    closed: false,
    close() {
      if (shell.closed) {
        return;
      }
      shell.closed = true;
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      if (app.modalClose === shell.close) {
        app.modalClose = null;
      }
      endOverlay();
      if (shell.onClose) {
        const callback = shell.onClose;
        shell.onClose = null;
        callback();
      }
    },
  };

  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      shell.close();
    }
  };
  closeButton.addEventListener('click', shell.close);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) {
      shell.close();
    }
  });
  document.addEventListener('keydown', onKey);
  app.modalClose = shell.close;
  shell.onClose = onClose || null;
  elements.modalRoot.append(backdrop);
  requestAnimationFrame(() => {
    const field = dialog.querySelector('input, select, textarea');
    if (field) {
      field.focus();
      return;
    }
    dialog.tabIndex = -1;
    dialog.focus({ preventScroll: true });
  });
  return shell;
}

function closeModal() {
  if (app.modalClose) {
    app.modalClose();
  }
}

function confirmAction({ title, message, detail, confirmLabel, danger }) {
  return new Promise((resolve) => {
    let settled = false;
    const onKey = (event) => {
      if (event.key !== 'Enter') {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      finish(true);
    };
    const cleanup = () => document.removeEventListener('keydown', onKey);
    const finish = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      shell.close();
      resolve(value);
    };
    const shell = createModalShell({
      title,
      onClose: () => {
        cleanup();
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
    });
    shell.body.append(el('p', 'card-note', message));
    if (detail) {
      const warning = el('div', 'modal-warning');
      warning.append(iconNode('warning', 17));
      warning.append(el('span', null, detail));
      shell.body.append(warning);
    }
    const cancel = el('button', 'btn btn-secondary', 'Отмена');
    cancel.type = 'button';
    cancel.addEventListener('click', () => finish(false));
    const confirm = el('button', `btn ${danger ? 'btn-danger' : 'btn-primary'}`, confirmLabel);
    confirm.type = 'button';
    confirm.addEventListener('click', () => finish(true));
    shell.foot.append(cancel, confirm);
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => cancel.focus());
  });
}

function openGroupEditor(groupId, attempt = 0) {
  const group = (app.data?.groups || []).find((item) => item.id === groupId);
  if (!group) {
    if (attempt < 2) {
      setTimeout(() => openGroupEditor(groupId, attempt + 1), 60);
    }
    return;
  }
  let selectedColor = group.color || GROUP_COLORS[0];
  const shell = createModalShell({
    title: 'Группа вкладок',
    subtitle: 'Название и цвет видны в строке вкладок.',
  });
  const field = el('label');
  field.append(el('span', 'field-label', 'Название группы'));
  const input = el('input', 'text-input');
  input.type = 'text';
  input.maxLength = 30;
  input.value = group.name;
  field.append(input);
  const colorBlock = el('div');
  colorBlock.append(el('span', 'field-label', 'Цвет'));
  const colorRow = el('div', 'color-row');
  for (const color of GROUP_COLORS) {
    const swatch = el('button', `color-swatch${color === selectedColor ? ' is-active' : ''}`);
    swatch.type = 'button';
    swatch.style.background = color;
    swatch.title = color;
    swatch.setAttribute('aria-label', `Цвет ${color}`);
    swatch.addEventListener('click', () => {
      selectedColor = color;
      for (const item of colorRow.querySelectorAll('.color-swatch')) {
        item.classList.toggle('is-active', item === swatch);
      }
    });
    colorRow.append(swatch);
  }
  colorBlock.append(colorRow);
  const error = el('div', 'form-error');
  shell.body.append(field, colorBlock, error);

  const remove = el('button', 'btn btn-danger-soft', 'Удалить группу');
  remove.type = 'button';
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    try {
      await api.ungroup(group.id);
      shell.close();
      showToast('Группа удалена, вкладки остались');
    } catch (failure) {
      error.textContent = failure.message;
      remove.disabled = false;
    }
  });
  shell.body.append(remove);

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const save = el('button', 'btn btn-primary', 'Сохранить');
  save.type = 'button';
  save.addEventListener('click', async () => {
    const name = input.value.trim();
    if (!name) {
      error.textContent = 'Введите название группы';
      input.focus();
      return;
    }
    save.disabled = true;
    try {
      await api.updateGroup(group.id, { name, color: selectedColor });
      shell.close();
    } catch (failure) {
      error.textContent = failure.message;
      save.disabled = false;
    }
  });
  shell.foot.append(cancel, save);
  input.focus();
  input.select();
}

function openFindBar() {
  const data = app.data;
  if (!data || data.panel || data.isNewTab) {
    showToast('Поиск работает на веб-страницах');
    return;
  }
  if (!app.findOpen) {
    app.findOpen = true;
    app.findTabId = data.activeTabId;
    document.body.classList.add('find-open');
    elements.findbar.classList.remove('hidden');
    api.setFindBarOpen(true).catch((error) => showToast(error.message, 'error'));
  }
  elements.findInput.focus();
  elements.findInput.select();
  if (elements.findInput.value.trim()) {
    runFind(false);
  }
}

function closeFindBar() {
  if (!app.findOpen) {
    return;
  }
  app.findOpen = false;
  app.findTabId = null;
  if (app.findTimer) {
    clearTimeout(app.findTimer);
    app.findTimer = null;
  }
  document.body.classList.remove('find-open');
  elements.findbar.classList.add('hidden');
  elements.findCount.textContent = '0/0';
  elements.findCount.classList.remove('is-empty');
  api.stopFind().catch(() => {});
  api.setFindBarOpen(false).catch(() => {});
}

function runFind(findNext, forward = true) {
  const text = elements.findInput.value;
  if (!text.trim()) {
    elements.findCount.textContent = '0/0';
    elements.findCount.classList.remove('is-empty');
    api.stopFind().catch(() => {});
    return;
  }
  api
    .findInPage(text, { forward, findNext })
    .then((found) => {
      if (!found) {
        elements.findCount.textContent = '0/0';
        elements.findCount.classList.add('is-empty');
      }
    })
    .catch((error) => showToast(error.message, 'error'));
}

function updateFindResult(result) {
  if (!app.findOpen || !result) {
    return;
  }
  const matches = Math.max(0, Number(result.matches) || 0);
  const active = Math.max(0, Number(result.active) || 0);
  elements.findCount.textContent = `${active}/${matches}`;
  elements.findCount.classList.toggle('is-empty', matches === 0);
}

function focusAddress() {
  const input = app.data?.fullscreen && app.data.isNewTab
    ? elements.newtabInput
    : elements.addressInput;
  input.focus();
  input.select();
}

function openSuggestions() {
  if (app.suggestOpen) {
    return;
  }
  app.suggestOpen = true;
  app.suggestIndex = -1;
  elements.addressInput.setAttribute('aria-expanded', 'true');
  refreshSuggestions('');
}

function closeSuggestions() {
  if (!app.suggestOpen) {
    return;
  }
  app.suggestOpen = false;
  app.suggestIndex = -1;
  app.suggestItems = [];
  app.suggestQuery = '';
  app.suggestSeq += 1;
  if (app.suggestTimer) {
    clearTimeout(app.suggestTimer);
    app.suggestTimer = null;
  }
  elements.addressInput.setAttribute('aria-expanded', 'false');
  elements.addressInput.removeAttribute('aria-activedescendant');
  elements.addressSuggestions.classList.add('hidden');
  elements.addressSuggestions.replaceChildren();
  hideSuggestOverlay();
}

function showSuggestOverlay() {
  if (app.suggestOverlay) {
    return;
  }
  app.suggestOverlay = true;
  beginOverlay();
}

function hideSuggestOverlay() {
  if (!app.suggestOverlay) {
    return;
  }
  app.suggestOverlay = false;
  endOverlay();
}

function refreshSuggestions(query) {
  const seq = ++app.suggestSeq;
  app.suggestQuery = String(query || '');
  api
    .suggest(query)
    .then((items) => {
      if (seq !== app.suggestSeq || !app.suggestOpen) {
        return;
      }
      app.suggestItems = Array.isArray(items) ? items : [];
      app.suggestIndex = -1;
      renderSuggestions();
    })
    .catch(() => {
      if (seq !== app.suggestSeq || !app.suggestOpen) {
        return;
      }
      app.suggestItems = [];
      renderSuggestions();
    });
}

function renderSuggestions() {
  const list = elements.addressSuggestions;
  list.replaceChildren();
  if (app.suggestItems.length === 0) {
    if (!app.suggestQuery.trim()) {
      list.classList.add('hidden');
      hideSuggestOverlay();
      return;
    }
    showSuggestOverlay();
    list.classList.remove('hidden');
    list.append(
      el(
        'div',
        'suggestion-empty',
        'Ничего не найдено. Нажмите Enter, чтобы найти в интернете.',
      ),
    );
    return;
  }
  showSuggestOverlay();
  list.classList.remove('hidden');
  app.suggestItems.forEach((item, index) => {
    const button = el('button', 'suggestion');
    button.type = 'button';
    button.id = `addressSuggestion${index}`;
    button.dataset.index = String(index);
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');
    const iconName =
      item.type === 'bookmark'
        ? 'star'
        : item.type === 'search'
          ? 'search'
          : item.type === 'url'
            ? 'globe'
            : item.type === 'extension'
              ? 'puzzle'
              : 'history';
    button.append(
      item.type === 'extension' && item.icon
        ? extensionIconNode({ icon: item.icon }, 'suggestion-icon', 15)
        : iconNode(iconName, 15, 'suggestion-icon'),
    );
    const main = el('span', 'suggestion-main');
    main.append(el('span', 'suggestion-title', item.title || item.url));
    const secondary =
      item.type === 'search'
        ? `Поиск в ${engineLabel()}`
        : item.type === 'extension'
          ? item.subtitle || 'Расширение'
          : displayUrl(item.url);
    main.append(el('span', 'suggestion-url', secondary));
    button.append(main);
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => chooseSuggestion(item));
    button.addEventListener('mouseenter', () => setSuggestIndex(index, false));
    list.append(button);
  });
}

function setSuggestIndex(index, applyValue) {
  const count = app.suggestItems.length;
  if (count === 0) {
    return;
  }
  app.suggestIndex = index < 0 ? count - 1 : index >= count ? 0 : index;
  for (const node of elements.addressSuggestions.querySelectorAll('.suggestion')) {
    const selected = Number(node.dataset.index) === app.suggestIndex;
    node.classList.toggle('is-selected', selected);
    node.setAttribute('aria-selected', selected ? 'true' : 'false');
  }
  const item = app.suggestItems[app.suggestIndex];
  if (item) {
    elements.addressInput.setAttribute('aria-activedescendant', `addressSuggestion${app.suggestIndex}`);
    if (applyValue && item.type !== 'extension') {
      elements.addressInput.value = displayUrl(item.url);
    }
    const node = elements.addressSuggestions.querySelector('.suggestion.is-selected');
    if (node) {
      node.scrollIntoView({ block: 'nearest' });
    }
  }
}

function chooseSuggestion(item) {
  if (!item) {
    return;
  }
  if (item.type === 'extension') {
    closeSuggestions();
    elements.addressInput.blur();
    launchExtension(
      {
        id: item.extensionId,
        name: item.title,
        action: { canLaunch: item.canLaunch, reason: item.subtitle },
      },
      elements.addressForm,
    );
    return;
  }
  closeSuggestions();
  elements.addressInput.blur();
  navigateTo(item.url);
}

function bind() {
  elements.tabstrip = byId('tabstrip');
  elements.newTabBtn = byId('newTabBtn');
  elements.backBtn = byId('backBtn');
  elements.forwardBtn = byId('forwardBtn');
  elements.reloadBtn = byId('reloadBtn');
  elements.reloadIcon = elements.reloadBtn.firstElementChild;
  elements.addressForm = byId('addressForm');
  elements.addressInput = byId('addressInput');
  elements.addressSuggestions = byId('addressSuggestions');
  elements.securityIcon = byId('securityIcon');
  elements.passwordBtn = byId('passwordBtn');
  elements.autofillPopup = byId('autofillPopup');
  elements.bookmarkBtn = byId('bookmarkBtn');
  elements.bookmarkIcon = elements.bookmarkBtn.firstElementChild;
  elements.fireproofBtn = byId('fireproofBtn');
  elements.adblockBtn = byId('adblockBtn');
  elements.adblockState = elements.adblockBtn.querySelector('.adblock-state-label');
  elements.burnBtn = byId('burnBtn');
  elements.extensionsBtn = byId('extensionsBtn');
  elements.pinnedExtensions = byId('pinnedExtensions');
  elements.extensionsMenu = byId('extensionsMenu');
  elements.storeInstallBtn = byId('storeInstallBtn');
  elements.menuBtn = byId('menuBtn');
  elements.menuPopup = byId('menuPopup');
  elements.managerBtn = byId('managerBtn');
  elements.profileAvatar = byId('profileAvatar');
  elements.newTabPage = byId('newTabPage');
  elements.errorPage = byId('errorPage');
  elements.errorMark = byId('errorMark');
  elements.errorTitle = byId('errorTitle');
  elements.errorText = byId('errorText');
  elements.errorDetail = byId('errorDetail');
  elements.errorRetry = byId('errorRetry');
  elements.errorBack = byId('errorBack');
  elements.newtabProfile = byId('newtabProfile');
  elements.newtabForm = byId('newtabForm');
  elements.newtabInput = byId('newtabInput');
  elements.newtabTiles = byId('newtabTiles');
  elements.newtabTilesLabel = byId('newtabTilesLabel');
  elements.shortcutsGrid = byId('shortcutsGrid');
  elements.shortcutsCount = byId('shortcutsCount');
  elements.shortcutAddBtn = byId('shortcutAddBtn');
  elements.shortcutEditBtn = byId('shortcutEditBtn');
  elements.newtabActions = byId('newtabActions');
  elements.newtabNote = byId('newtabNote');
  elements.page = byId('page');
  elements.pageTitle = byId('pageTitle');
  elements.pageSubtitle = byId('pageSubtitle');
  elements.pageTools = byId('pageTools');
  elements.pageBody = byId('pageBody');
  elements.findbar = byId('findbar');
  elements.bookmarksBar = byId('bookmarksBar');
  elements.surfaceSnapshot = byId('surfaceSnapshot');
  elements.findInput = byId('findInput');
  elements.findCount = byId('findCount');
  elements.findPrevBtn = byId('findPrevBtn');
  elements.findNextBtn = byId('findNextBtn');
  elements.findCloseBtn = byId('findCloseBtn');
  elements.modalRoot = byId('modalRoot');
  elements.toastRoot = byId('toastRoot');

  hydrateIcons();

  elements.newTabBtn.addEventListener('click', () => {
    api.newTab().catch((error) => showToast(error.message, 'error'));
  });

  elements.backBtn.addEventListener('click', () => {
    api.back().catch((error) => showToast(error.message, 'error'));
  });
  elements.forwardBtn.addEventListener('click', () => {
    api.forward().catch((error) => showToast(error.message, 'error'));
  });
  elements.reloadBtn.addEventListener('click', () => {
    const action = app.data?.loading ? api.stop : api.reload;
    action().catch((error) => showToast(error.message, 'error'));
  });

  elements.errorRetry.addEventListener('click', () => {
    api.retryTab().catch((error) => showToast(error.message, 'error'));
  });

  elements.errorBack.addEventListener('click', () => {
    api.back().catch((error) => showToast(error.message, 'error'));
  });

  elements.addressForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (app.suggestOpen && app.suggestIndex >= 0) {
      chooseSuggestion(app.suggestItems[app.suggestIndex]);
      return;
    }
    const value = elements.addressInput.value.trim();
    if (!value) {
      return;
    }
    closeSuggestions();
    elements.addressInput.blur();
    navigateTo(value);
  });

  elements.addressInput.addEventListener('focus', () => {
    const url = app.data && app.data.url;
    if (url) {
      elements.addressInput.value = url;
    }
    elements.addressInput.select();
    openSuggestions();
  });

  elements.addressInput.addEventListener('input', () => {
    if (!app.suggestOpen) {
      openSuggestions();
    }
    if (app.suggestTimer) {
      clearTimeout(app.suggestTimer);
    }
    app.suggestTimer = setTimeout(() => {
      app.suggestTimer = null;
      refreshSuggestions(elements.addressInput.value.trim());
    }, 120);
  });

  elements.addressInput.addEventListener('blur', () => {
    elements.addressInput.value = displayUrl((app.data && app.data.url) || '');
    setTimeout(() => {
      if (document.activeElement === elements.addressInput) {
        return;
      }
      closeSuggestions();
    }, 120);
  });

  elements.addressInput.addEventListener('keydown', (event) => {
    if (app.suggestOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setSuggestIndex(
        app.suggestIndex + (event.key === 'ArrowDown' ? 1 : -1),
        true,
      );
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSuggestions();
      elements.addressInput.value = displayUrl((app.data && app.data.url) || '');
      elements.addressInput.blur();
    }
  });

  elements.bookmarkBtn.addEventListener('click', () => {
    api.toggleBookmark().catch((error) => showToast(error.message, 'error'));
  });

  elements.adblockBtn.addEventListener('click', () => {
    const adblock = app.data && app.data.adblock ? app.data.adblock : null;
    if (!adblock || !adblock.available) {
      showToast('Движок блокировки недоступен', 'error');
      return;
    }
    if (!adblock.enabled) {
      openPanel('extensions').catch((error) => showToast(error.message, 'error'));
      return;
    }
    if (!adblock.currentSite) {
      openPanel('extensions').catch((error) => showToast(error.message, 'error'));
      return;
    }
    api.setAdblockException(adblock.currentSite, !adblock.currentException)
      .then(() => refreshPage())
      .catch((error) => showToast(error.message, 'error'));
  });

  elements.fireproofBtn.addEventListener('click', () => {
    api.toggleFireproof().catch((error) => showToast(error.message, 'error'));
  });

  elements.passwordBtn.addEventListener('click', () => {
    requestAutofillFromToolbar();
  });
  elements.autofillPopup.addEventListener('keydown', onAutofillKeydown);

  elements.findInput.addEventListener('input', () => {
    if (app.findTimer) {
      clearTimeout(app.findTimer);
    }
    app.findTimer = setTimeout(() => {
      app.findTimer = null;
      runFind(false);
    }, 160);
  });

  elements.findInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runFind(true, !event.shiftKey);
    }
  });

  elements.findPrevBtn.addEventListener('click', () => runFind(true, false));
  elements.findNextBtn.addEventListener('click', () => runFind(true, true));
  elements.findCloseBtn.addEventListener('click', () => closeFindBar());

  elements.burnBtn.addEventListener('click', () => openPanel('burn'));
  elements.extensionsBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleExtensionsMenu();
  });
  elements.storeInstallBtn.addEventListener('click', () => {
    const listing = app.data && app.data.storeListing;
    if (!listing || !listing.url) {
      openStoreInstaller();
      return;
    }
    openStoreInstaller(listing.url);
  });
  elements.menuBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleMenu();
  });
  elements.managerBtn.addEventListener('click', () => {
    api.openManager().catch((error) => showToast(error.message, 'error'));
  });

  elements.newtabForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = elements.newtabInput.value.trim();
    if (!value) {
      elements.newtabInput.focus();
      return;
    }
    elements.newtabInput.value = '';
    navigateTo(value);
  });

  elements.newtabActions.addEventListener('click', (event) => {
    const button = event.target.closest('.quick-action');
    if (!button || !button.dataset.page) {
      return;
    }
    openPanel(button.dataset.page);
  });

  elements.shortcutAddBtn.addEventListener('click', () => {
    openShortcutPicker().catch((error) => showToast(error.message, 'error'));
  });

  elements.shortcutEditBtn.addEventListener('click', () => {
    const items = Array.isArray(app.data?.shortcutItems) ? app.data.shortcutItems : [];
    if (items.length === 0) {
      return;
    }
    app.shortcutsEditing = !app.shortcutsEditing;
    renderShortcuts(app.data);
    const first = elements.shortcutsGrid.querySelector('.shortcut-link');
    if (first) {
      first.focus();
    }
  });

  elements.tabstrip.addEventListener(
    'wheel',
    (event) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
        return;
      }
      elements.tabstrip.scrollLeft += event.deltaY;
      event.preventDefault();
    },
    { passive: false },
  );

  elements.tabstrip.addEventListener('dblclick', (event) => {
    if (event.target === elements.tabstrip) {
      api.newTab().catch((error) => showToast(error.message, 'error'));
    }
  });

  elements.tabstrip.addEventListener('dragover', (event) => {
    if (!app.dragId || event.target !== elements.tabstrip) {
      return;
    }
    event.preventDefault();
    clearDropIndicators();
    app.dropTarget = { id: null, after: true };
  });

  elements.tabstrip.addEventListener('drop', (event) => {
    if (!app.dragId || event.target !== elements.tabstrip) {
      return;
    }
    event.preventDefault();
    const dragId = app.dragId;
    clearDropIndicators();
    app.dragId = null;
    app.dropTarget = null;
    if (!dragId || !app.data) {
      return;
    }
    const ids = app.data.tabs.map((tab) => tab.id).filter((id) => id !== dragId);
    ids.push(dragId);
    api.reorderTabs(ids).catch((error) => showToast(error.message, 'error'));
  });

  document.addEventListener('mousedown', (event) => {
    if (app.suggestOpen && !elements.addressForm.contains(event.target)) {
      closeSuggestions();
    }
    if (
      app.extensionMenuOpen &&
      !elements.extensionsMenu.contains(event.target) &&
      !elements.extensionsBtn.contains(event.target)
    ) {
      closeExtensionsMenu();
    }
    if (
      app.autofillOpen &&
      !elements.autofillPopup.contains(event.target) &&
      !elements.passwordBtn.contains(event.target)
    ) {
      closeAutofillPopup({ notify: true, focus: false });
    }
    if (!app.menuOpen) {
      return;
    }
    if (elements.menuPopup.contains(event.target) || elements.menuBtn.contains(event.target)) {
      return;
    }
    closeMenu();
  });

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      focusAddress();
      return;
    }
    if (event.key === 'Escape' && app.findOpen) {
      event.preventDefault();
      closeFindBar();
      return;
    }
    if (event.key !== 'Escape') {
      return;
    }
    if (app.modalClose) {
      closeModal();
      return;
    }
    if (app.autofillOpen) {
      closeAutofillPopup({ notify: true, focus: true });
      return;
    }
    if (app.menuOpen) {
      closeMenu();
      return;
    }
    if (app.extensionMenuOpen) {
      closeExtensionsMenu();
      return;
    }
    if (app.page) {
      closePage();
      return;
    }
    if (document.activeElement === elements.addressInput) {
      elements.addressInput.value = app.data?.url || '';
      elements.addressInput.blur();
    }
  });

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', () => {
    if ((app.data?.theme || 'system') === 'system') {
      applyTheme();
    }
  });

  api.onState(update);
  api.onToast((payload) => {
    if (payload && payload.message) {
      appendToast(payload.message, payload.type);
    }
  });
  api.onFocusAddress(() => focusAddress());
  api.onEditGroup((payload) => {
    if (payload && payload.groupId) {
      openGroupEditor(payload.groupId);
    }
  });
  api.onEditShortcut((payload) => {
    if (!payload || !payload.id || !app.data) {
      return;
    }
    const shortcut = (app.data.shortcutItems || []).find((item) => item.id === payload.id);
    if (shortcut) {
      openShortcutEditor(shortcut);
    }
  });
  api.onOpenFind(() => openFindBar());
  api.onFindResult((payload) => updateFindResult(payload));
  api.onPasswordPrompt((payload) => showPasswordPrompt(payload));
  api.onAutofillOffer((payload) => {
    showAutofillOffer(payload).catch((error) => showToast(error.message, 'error'));
  });
  api.onAutofillClose((payload) => {
    const offer = app.autofill;
    if (!payload || !offer || payload.requestId === offer.requestId) {
      closeAutofillPopup({ notify: false, focus: false });
    }
  });
  api.getState()
    .then(update)
    .catch((error) => showToast(error.message, 'error'));
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bind);
} else {
  bind();
}
