'use strict';

const api = window.cerberusManager;
const updateWindowControls = window.mountWindowControls(api, showToast);
const catalog = window.CerberusCatalog;
const appearance = window.CerberusAppearance;
const Icons = window.CerberusIcons;

const app = {
  data: null,
  view: 'profiles',
  query: '',
  modalClose: null,
  migrationDismissed: false,
  settingsTab: 'general',
  passwordItems: [],
  passwordsRequest: 0,
  passwordsLoading: false,
  extensions: null,
  extensionProfileId: null,
  extensionsRequest: 0,
  extensionsLoading: false,
  defaultBrowser: null,
  defaultBrowserRequest: 0,
  startup: null,
  startupRequest: 0,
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

function iconNode(name, size) {
  const span = el('span', 'icon-slot');
  span.innerHTML = Icons.svg(name, size);
  return span;
}

function hydrateIcons(root) {
  for (const node of (root || document).querySelectorAll('[data-icon]')) {
    const name = node.dataset.icon;
    if (!name) {
      continue;
    }
    const size = node.dataset.iconSize ? Number(node.dataset.iconSize) : undefined;
    node.innerHTML = Icons.svg(name, size);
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

function formatDate(value) {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  const time = date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });
  if (sameDay) {
    return `сегодня, ${time}`;
  }
  if (isYesterday) {
    return `вчера, ${time}`;
  }
  return date.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function shortPath(value) {
  const parts = String(value || '').split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) {
    return value || '';
  }
  return `...\\${parts.slice(-2).join('\\')}`;
}

function showToast(message, type) {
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

function applyTheme() {
  const settings = app.data?.settings || {};
  const theme = settings.theme || 'system';
  const dark =
    typeof app.data?.dark === 'boolean'
      ? app.data.dark
      : theme === 'dark' ||
        (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.animations = settings.animations === false ? 'false' : 'true';
  if (app.data?.tokens) {
    catalog.applyTokens(root, app.data.tokens);
  } else {
    const accent = catalog.accentPalette(settings.accent || 'auto', dark);
    root.style.setProperty('--accent', accent.accent);
    root.style.setProperty('--accent-strong', accent.strong);
    root.style.setProperty('--accent-soft', accent.soft);
    root.style.setProperty('--on-accent', accent.on);
    root.style.setProperty('--focus', accent.focus);
  }
  const packData = app.data?.iconPackData || {};
  const packChanged = Icons.setPack(
    packData.base || app.data?.iconPack || 'line',
    packData.overrides || {},
  );
  Icons.setScale(catalog.iconScaleValue(settings.iconScale || 'normal'));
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

function update(data) {
  app.data = data;
  applyTheme();
  updateWindowControls?.(data.maximized);
  renderAll();
}

function renderAll() {
  if (!app.data) {
    return;
  }
  const data = app.data;
  elements.sidebarDataPath.textContent = shortPath(data.dataDir);
  elements.sidebarDataPath.title = data.dataDir;
  const migration = data.migration;
  elements.migrationBanner.classList.toggle('hidden', !migration || app.migrationDismissed);
  if (migration) {
    elements.migrationText.textContent =
      `Профилей: ${migration.profiles}, закладок: ${migration.bookmarks}, записей истории: ${migration.history}. ` +
      'Cookies, входы и расширения не переносились. Каталог Kedr не изменён.';
  }
  const pendingLink = data.pendingLink || '';
  elements.pendingLinkBanner.classList.toggle('hidden', !pendingLink);
  if (pendingLink) {
    elements.pendingLinkText.textContent =
      `${pendingLink}. Выберите профиль, чтобы открыть ссылку, или отклоните её.`;
  }
  renderProfiles();
  renderSettings();
  renderAbout();
  renderView();
}

function renderView() {
  for (const button of document.querySelectorAll('.nav-item')) {
    button.classList.toggle('is-active', button.dataset.view === app.view);
  }
  for (const view of document.querySelectorAll('.view')) {
    view.classList.toggle('hidden', view.id !== `view-${app.view}`);
  }
}

function setView(view) {
  if (!['profiles', 'settings', 'about'].includes(view)) {
    return;
  }
  app.view = view;
  renderAll();
  if (view === 'settings') {
    setSettingsTab(app.settingsTab, { activate: false });
    loadPasswords();
    loadExtensions();
    loadDefaultBrowser();
    if (app.settingsTab === 'general') {
      loadStartupStatus();
    }
  }
}

function profileColor(profile) {
  return catalog.colorValue(profile.color);
}

function profileAvatarMarkup(profile, size) {
  if (profile.icon === 'letter') {
    return Icons.profileLetter(profile.name, size);
  }
  return Icons.profileIcon(profile.icon, size);
}

function paintAvatar(node, profile, size) {
  const color = profileColor(profile);
  node.style.background = color;
  node.style.color = catalog.contrastOn(color);
  node.innerHTML = profileAvatarMarkup(profile, size);
}

function typeBadge() {
  const badge = el('span', 'type-badge');
  badge.append(iconNode('fire', 11), el('span', null, 'Сгорающий'));
  return badge;
}

function renderProfiles() {
  const data = app.data;
  const grid = elements.profilesGrid;
  const empty = elements.emptyState;
  grid.replaceChildren();
  const query = app.query.trim().toLocaleLowerCase('ru');
  const profiles = data.profiles.filter((profile) =>
    query ? profile.name.toLocaleLowerCase('ru').includes(query) : true,
  );
  const running = data.runningProfileIds.length;

  elements.profilesSubtitle.textContent =
    data.profiles.length === 0
      ? 'Создайте профиль, чтобы начать работу'
      : `${data.profiles.length} ${plural(data.profiles.length, 'профиль', 'профиля', 'профилей')}${
          running ? `, открыто ${running}` : ''
        }`;

  if (profiles.length === 0) {
    grid.classList.add('hidden');
    empty.classList.remove('hidden');
    if (data.profiles.length === 0) {
      elements.emptyTitle.textContent = 'Создайте первый профиль';
      elements.emptyText.textContent =
        'В каждом профиле свои cookies, входы, история, закладки, расширения и разрешения сайтов.';
      elements.emptyCreateBtn.classList.remove('hidden');
    } else {
      elements.emptyTitle.textContent = 'Профиль не найден';
      elements.emptyText.textContent = 'Измените запрос или очистите поле поиска.';
      elements.emptyCreateBtn.classList.add('hidden');
    }
    return;
  }

  grid.classList.remove('hidden');
  empty.classList.add('hidden');

  for (const profile of profiles) {
    grid.append(createProfileCard(profile));
  }
}

function createProfileCard(profile) {
  const card = el('article', 'profile-card');
  card.dataset.id = profile.id;
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `Открыть профиль ${profile.name}`);
  card.style.setProperty('--profile-color', profileColor(profile));

  const head = el('div', 'profile-card-head');
  const avatar = el('div', 'profile-avatar');
  paintAvatar(avatar, profile, 23);
  if (profile.type === 'burn') {
    const flame = el('span', 'avatar-flame');
    flame.append(iconNode('fire', 10));
    avatar.append(flame);
  }

  const title = el('div', 'profile-title');
  const titleRow = el('div', 'profile-title-row');
  const name = el('h3', null, profile.name);
  name.title = profile.name;
  titleRow.append(name);
  if (profile.type === 'burn') {
    titleRow.append(typeBadge());
  }
  title.append(titleRow);
  if (profile.openWindows > 0) {
    const status = el('div', 'profile-status');
    status.append(el('span', 'status-dot is-open'));
    status.append(el('span', null, `Открыт, окон: ${profile.openWindows}`));
    title.append(status);
  }

  const tools = el('div', 'profile-card-tools');
  const editButton = el('button', 'icon-btn');
  editButton.type = 'button';
  editButton.title = 'Изменить профиль';
  editButton.setAttribute('aria-label', 'Изменить профиль');
  editButton.innerHTML = Icons.svg('edit', 16);
  editButton.addEventListener('click', (event) => {
    event.stopPropagation();
    openProfileModal(profile);
  });
  const deleteButton = el('button', 'icon-btn danger');
  deleteButton.type = 'button';
  deleteButton.title = 'Удалить профиль';
  deleteButton.setAttribute('aria-label', 'Удалить профиль');
  deleteButton.innerHTML = Icons.svg('trash', 16);
  deleteButton.addEventListener('click', (event) => {
    event.stopPropagation();
    openDeleteModal(profile);
  });
  tools.append(editButton, deleteButton);
  head.append(avatar, title, tools);

  const meta = el('div', 'profile-meta');
  if (profile.extensionsCount > 0) {
    const extensions = el('span', 'meta-pill');
    extensions.innerHTML = `${Icons.svg('puzzle', 13)}<span>${profile.extensionsCount} ${plural(
      profile.extensionsCount,
      'расширение',
      'расширения',
      'расширений',
    )}</span>`;
    meta.append(extensions);
  }
  if (profile.type === 'burn' && profile.fireproofSites > 0) {
    const fireproof = el('span', 'meta-pill');
    fireproof.innerHTML = `${Icons.svg('shieldCheck', 13)}<span>${profile.fireproofSites} ${plural(
      profile.fireproofSites,
      'огнеупорный сайт',
      'огнеупорных сайта',
      'огнеупорных сайтов',
    )}</span>`;
    meta.append(fireproof);
  }
  const opened = formatDate(profile.lastOpenedAt);
  if (opened) {
    const last = el('span', 'meta-pill');
    last.innerHTML = `${Icons.svg('history', 13)}<span>Был открыт ${opened}</span>`;
    meta.append(last);
  }
  if (profile.extensionsErrorCount > 0) {
    const error = el('span', 'meta-pill');
    error.innerHTML = `${Icons.svg('warning', 13)}<span>${profile.extensionsErrorCount} с ошибкой</span>`;
    meta.append(error);
  }

  const foot = el('div', 'profile-card-foot');
  const openButton = el('button', 'btn btn-primary');
  openButton.type = 'button';
  openButton.innerHTML = `${Icons.svg('external', 16)}<span>${
    profile.openWindows > 0 ? 'Перейти' : 'Открыть'
  }</span>`;
  openButton.addEventListener('click', (event) => {
    event.stopPropagation();
    openProfile(profile.id);
  });
  const newWindowButton = el('button', 'btn btn-secondary');
  newWindowButton.type = 'button';
  newWindowButton.innerHTML = `${Icons.svg('window', 16)}<span>Новое окно</span>`;
  newWindowButton.addEventListener('click', (event) => {
    event.stopPropagation();
    newWindow(profile.id);
  });
  foot.append(openButton, newWindowButton);

  card.addEventListener('click', (event) => {
    if (event.target.closest('button')) {
      return;
    }
    if (event.shiftKey) {
      newWindow(profile.id);
    } else {
      openProfile(profile.id);
    }
  });
  card.addEventListener('keydown', (event) => {
    if (event.target !== card || (event.key !== 'Enter' && event.key !== ' ')) {
      return;
    }
    event.preventDefault();
    if (event.shiftKey) {
      newWindow(profile.id);
    } else {
      openProfile(profile.id);
    }
  });

  card.append(head);
  if (meta.children.length > 0) {
    card.append(meta);
  }
  card.append(foot);
  return card;
}

async function openProfile(profileId) {
  try {
    await api.openProfile(profileId);
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function newWindow(profileId) {
  try {
    await api.newWindow(profileId);
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function paletteById(data, id) {
  return (data.palettes || []).find((item) => item.id === id) || null;
}

function themeById(data, id) {
  return (data.themes || []).find((item) => item.id === id) || null;
}

function activePaletteId(data) {
  const value = data.settings.palette || data.settings.customTheme || 'cerberus';
  return appearance.normalizePaletteId(value);
}

function paletteTokens(data, id, dark) {
  const builtin = paletteById(data, id);
  if (builtin) {
    return { ...(dark ? builtin.dark : builtin.light) };
  }
  const theme = themeById(data, id);
  if (theme) {
    if (theme.schemaVersion === 2) {
      return { ...theme.tokens };
    }
    return { ...(dark ? theme.dark : theme.light) };
  }
  const fallback = paletteById(data, 'cerberus');
  return { ...(dark ? fallback.dark : fallback.light) };
}

function paletteDark(data, id) {
  const theme = themeById(data, id);
  if (theme && theme.schemaVersion === 2) {
    return theme.dark === true;
  }
  return Boolean(data.dark);
}

function previewSwatches(data, id) {
  const dark = paletteDark(data, id);
  const tokens = paletteTokens(data, id, dark);
  return [
    tokens.bg,
    tokens['chrome-bg'],
    tokens['surface-2'],
    tokens.surface,
    tokens.accent,
    tokens.text,
  ].filter(Boolean);
}

async function choosePalette(id) {
  try {
    await api.setPalette(id);
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function renderAppearance(data) {
  const grid = elements.appearancePaletteGrid;
  if (!grid) {
    return;
  }
  const active = activePaletteId(data);
  grid.replaceChildren();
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
      description: item.schemaVersion === 2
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
    const preview = el('span', 'palette-preview');
    const tokens = paletteTokens(data, item.id, paletteDark(data, item.id));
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
    for (const color of previewSwatches(data, item.id)) {
      const dot = el('span', 'palette-swatch');
      dot.style.background = color;
      body.append(dot);
    }
    preview.append(bar, body);
    const title = el('span', 'palette-card-title');
    title.append(el('strong', null, item.label));
    if (!item.builtin) {
      title.append(el('span', 'palette-badge', 'Своя'));
    }
    card.append(preview, title, el('span', 'palette-card-note', item.description));
    card.addEventListener('click', () => choosePalette(item.id));
    grid.append(card);
  }
  const isCustom = !appearance.isBuiltinPalette(active);
  for (const button of [elements.appearanceEdit, elements.appearanceDelete, elements.appearanceExport]) {
    if (button) {
      button.disabled = !isCustom;
    }
  }
  const iconPack = data.iconPack || data.iconPackData?.id || 'line';
  const iconGrid = elements.appearanceIconPackGrid;
  if (iconGrid) {
    iconGrid.replaceChildren();
    for (const pack of data.iconPacks || []) {
      const card = el('button', `pack-card${pack.id === iconPack ? ' is-active' : ''}`);
      card.type = 'button';
      card.dataset.pack = pack.id;
      const preview = el('span', 'pack-preview');
      for (const name of ['search', 'settings', 'folder', 'close']) {
        const slot = el('span', 'pack-icon');
        slot.innerHTML = Icons.svgForPack(pack.base || pack.id, name, 18);
        preview.append(slot);
      }
      const title = el('span', 'pack-title');
      title.append(el('strong', null, pack.label));
      if (!pack.builtin) {
        title.append(el('span', 'palette-badge', 'Свой'));
      }
      card.append(preview, title, el('span', 'pack-note', pack.description));
      card.addEventListener('click', async () => {
        try {
          await api.setIconPack(pack.id);
        } catch (error) {
          showToast(error.message, 'error');
        }
      });
      iconGrid.append(card);
    }
  }
  const activePack = (data.iconPacks || []).find((pack) => pack.id === iconPack);
  const customPack = Boolean(activePack && !activePack.builtin);
  if (elements.appearanceExportIcons) {
    elements.appearanceExportIcons.disabled = !activePack;
  }
  if (elements.appearanceDeleteIcons) {
    elements.appearanceDeleteIcons.disabled = !customPack;
  }
  elements.iconScaleSelect.value = data.settings.iconScale || 'normal';
  elements.animationsToggle.checked = data.settings.animations !== false;
  elements.tabIconsToggle.checked = data.settings.tabIcons !== false;
}

function renderSettings() {
  const data = app.data;
  if (!data) {
    return;
  }
  if (elements.iconScaleSelect.options.length === 0) {
    for (const scale of catalog.UI_ICON_SCALES) {
      const option = document.createElement('option');
      option.value = scale.id;
      option.textContent = scale.label;
      elements.iconScaleSelect.append(option);
    }
  }
  if (elements.searchEngineSelect.options.length === 0) {
    for (const [id, engine] of Object.entries(catalog.SEARCH_ENGINES)) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = engine.label;
      elements.searchEngineSelect.append(option);
    }
  }
  elements.searchEngineSelect.value = data.settings.searchEngine;
  const keepOpen = data.settings.keepProfilePickerOpen !== false;
  elements.keepPickerOpen.checked = keepOpen;
  elements.pickerState.textContent = keepOpen
    ? 'Окно остаётся открытым после запуска профиля.'
    : 'Окно скрывается после запуска профиля.';
  elements.externalLinkModeSelect.value =
    data.settings.externalLinkMode === 'recent' ? 'recent' : 'ask';
  renderStartupStatus(data.settings.startup);
  elements.bookmarksBarToggle.checked = Boolean(data.settings.bookmarksBar);
  if (elements.tabFreezeSelect.options.length === 0) {
    for (const [value, text] of [
      ['-1', 'Сразу после переключения'],
      ['0', 'Никогда'],
      ['5', 'Через 5 минут'],
      ['10', 'Через 10 минут'],
      ['30', 'Через 30 минут'],
      ['60', 'Через час'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      elements.tabFreezeSelect.append(option);
    }
  }
  elements.tabFreezeSelect.value = String(Number(data.settings.tabFreezeMinutes ?? 10));
  elements.freezePinnedToggle.checked = Boolean(data.settings.freezePinnedTabs);
  if (document.activeElement !== elements.freezeWhitelistInput) {
    elements.freezeWhitelistInput.value = (data.settings.freezeWhitelist || []).join('\n');
  }
  elements.settingsDataPath.textContent = data.dataDir;
  elements.settingsDataPath.title = data.dataDir;
  const dataLocation = data.dataLocation || { configurable: true, source: 'default' };
  const dataConfigurable = dataLocation.configurable !== false;
  elements.settingsChangeData.disabled = !dataConfigurable;
  elements.settingsChangeData.title = dataConfigurable
    ? 'Выбрать другую папку для данных Cerberus'
    : 'Папка данных задана параметрами запуска или портативной сборкой';
  elements.settingsDataChangeNote.textContent = dataConfigurable
    ? 'При смене папки Cerberus перезапустится. Данные будут перенесены при следующем запуске, исходная папка останется на месте как резервная копия.'
    : 'Сейчас папка данных задана параметрами запуска или портативной сборкой. Изменить её в настройках нельзя.';
  if (dataLocation.error) {
    elements.settingsDataChangeNote.textContent += ` Ошибка переноса: ${dataLocation.error}`;
    elements.settingsDataChangeNote.classList.add('panel-note-error');
  } else {
    elements.settingsDataChangeNote.classList.remove('panel-note-error');
  }
  syncExtensionProfiles();
  renderAppearance(data);
}

function openPaletteEditor(data, requestedId, forceNew) {
  const activeId = requestedId && !appearance.isBuiltinPalette(requestedId)
    ? requestedId
    : activePaletteId(data);
  const existing = forceNew ? null : themeById(data, activeId);
  const builtin = forceNew ? null : paletteById(data, activeId);
  const baseId = existing?.base || (builtin ? builtin.id : (appearance.isBuiltinPalette(activeId) ? activeId : 'cerberus'));
  const dark = existing
    ? paletteDark(data, existing.id)
    : Boolean(data.dark);
  const draft = {
    id: existing ? existing.id : '',
    name: existing ? existing.name : 'Своя палитра',
    base: baseId,
    dark,
    tokens: paletteTokens(data, existing ? existing.id : baseId, dark),
  };
  const shell = createModalShell({
    title: existing ? 'Редактор палитры' : 'Новая палитра',
    subtitle: 'Изменения сразу видны в менеджере. Сохранение применит палитру ко всем окнам.',
    width: 'min(820px, calc(100vw - 40px))',
  });
  shell.onClose = () => applyTheme();
  shell.dialog.classList.add('palette-modal');

  const nameRow = el('div', 'setting-row palette-name-row');
  const nameText = el('div', 'setting-text');
  const nameLabel = el('label');
  nameLabel.append(el('strong', null, 'Название'));
  const nameHelp = el('span', null, 'Так палитра будет называться в списке');
  const nameInput = el('input', 'text-input theme-name');
  nameInput.type = 'text';
  nameInput.id = 'paletteNameInput';
  nameInput.maxLength = 60;
  nameInput.value = draft.name;
  nameLabel.htmlFor = nameInput.id;
  nameHelp.id = 'paletteNameHelp';
  nameInput.setAttribute('aria-describedby', nameHelp.id);
  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value;
  });
  nameText.append(nameLabel, nameHelp);
  nameRow.append(nameText, nameInput);
  shell.body.append(nameRow);

  const presetRow = el('div', 'setting-row');
  const presetText = el('div', 'setting-text');
  const presetLabel = el('label');
  presetLabel.append(el('strong', null, 'Основа'));
  const presetHelp = el('span', null, 'Набор цветов, с которого начинается палитра');
  const presetSelect = el('select', 'inline-select');
  presetSelect.id = 'palettePresetSelect';
  presetLabel.htmlFor = presetSelect.id;
  presetHelp.id = 'palettePresetHelp';
  presetSelect.setAttribute('aria-describedby', presetHelp.id);
  for (const preset of data.palettes || []) {
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = preset.label;
    presetSelect.append(option);
  }
  presetSelect.value = draft.base;
  const presetControls = el('div', 'preset-controls');
  presetControls.append(presetSelect);
  presetText.append(presetLabel, presetHelp);
  presetRow.append(presetText, presetControls);
  shell.body.append(presetRow);

  const warning = el('p', 'theme-warning hidden');
  const grid = el('div', 'theme-editor-groups');
  shell.body.append(grid, warning);

  const inputs = new Map();
  for (const group of appearance.COLOR_TOKEN_GROUPS) {
    const section = el('section', 'theme-editor-group');
    section.append(el('h3', null, group.label));
    const fields = el('div', 'theme-grid');
    for (const key of group.keys) {
      const label = appearance.COLOR_TOKEN_LABELS[key] || key;
      const field = el('label', 'theme-field');
      field.append(el('span', 'theme-field-label', label));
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
      fields.append(field);
      inputs.set(key, { picker, value });
    }
    section.append(fields);
    grid.append(section);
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
    draft.tokens = paletteTokens(data, draft.base, draft.dark);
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
      showToast(`Палитра «${saved.name}» сохранена`);
    } catch (error) {
      save.disabled = false;
      showToast(error.message, 'error');
    }
  });
  shell.foot.append(cancel, reset, save);
}

function confirmAppearance(title, message, confirmLabel) {
  return new Promise((resolve) => {
    const shell = createModalShell({ title, width: 'min(420px, calc(100vw - 40px))' });
    let settled = false;
    shell.body.append(el('p', 'modal-message', message));
    const cancel = el('button', 'btn btn-secondary', 'Отмена');
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      settled = true;
      shell.close();
      resolve(false);
    });
    const confirm = el('button', 'btn btn-primary', confirmLabel || 'Удалить');
    confirm.type = 'button';
    confirm.addEventListener('click', () => {
      settled = true;
      shell.close();
      resolve(true);
    });
    shell.onClose = () => {
      if (!settled) {
        resolve(false);
      }
    };
    shell.foot.append(cancel, confirm);
  });
}

function openDataFolderChange(info) {
  return new Promise((resolve) => {
    const shell = createModalShell({
      title: 'Перенос папки данных',
      subtitle: 'Cerberus сохранит вкладки, завершит работу и перенесёт данные при следующем запуске.',
      width: 'min(620px, calc(100vw - 40px))',
    });
    let settled = false;

    const currentLabel = el('span', 'field-label', 'Текущая папка');
    const currentPath = el('div', 'data-path', info.current);
    currentPath.id = 'dataFolderCurrent';
    currentPath.title = info.current;
    const targetLabel = el('span', 'field-label', 'Новая папка');
    const targetPath = el('div', 'data-path', info.target);
    targetPath.id = 'dataFolderTarget';
    targetPath.title = info.target;

    const warning = el(
      'p',
      'modal-message',
      'Данные будут скопированы в новую папку при следующем запуске, до открытия профилей. ' +
        'Исходная папка не удаляется и остаётся резервной копией. ' +
        'Не выключайте компьютер во время копирования. Если есть незавершённые загрузки, Cerberus предложит их прервать.',
    );
    shell.body.append(currentLabel, currentPath, targetLabel, targetPath, warning);

    const cancel = el('button', 'btn btn-secondary', 'Отмена');
    cancel.type = 'button';
    cancel.id = 'dataFolderCancel';
    cancel.addEventListener('click', () => {
      settled = true;
      resolve(false);
      shell.close();
    });
    const confirm = el('button', 'btn btn-primary', 'Перезапустить и перенести');
    confirm.type = 'button';
    confirm.id = 'dataFolderConfirm';
    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      cancel.disabled = true;
      try {
        const result = await api.setDataFolder(info.target);
        if (result && result.canceled) {
          confirm.disabled = false;
          cancel.disabled = false;
          showToast('Смена папки отменена. Данные остались на месте.');
          return;
        }
        settled = true;
        resolve(true);
        shell.close();
      } catch (error) {
        confirm.disabled = false;
        cancel.disabled = false;
        showToast(error.message, 'error');
      }
    });
    shell.onClose = () => {
      if (!settled) {
        resolve(false);
      }
    };
    shell.foot.append(cancel, confirm);
  });
}

async function chooseDataFolder() {
  try {
    const info = await api.chooseDataFolder();
    if (!info || info.canceled) {
      return;
    }
    await openDataFolderChange(info);
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function fillVersionList(target, versions) {
  target.replaceChildren();
  const rows = [
    ['Cerberus', versions.app],
    ['Electron', versions.electron],
    ['Chromium', versions.chromium],
    ['Node', versions.node],
    ['V8', String(versions.v8 || '').split('-')[0]],
  ];
  for (const [label, value] of rows) {
    target.append(el('dt', null, label), el('dd', null, value));
  }
}

function renderAbout() {
  const data = app.data;
  if (!data) {
    return;
  }
  elements.aboutVersion.textContent = `Версия ${data.versions.app}`;
  fillVersionList(elements.aboutVersions, data.versions);
}

function setSettingsTab(tab, options = {}) {
  const panes = [...document.querySelectorAll('[data-settings-pane]')];
  const target = panes.find((pane) => pane.dataset.settingsPane === tab) || panes[0];
  if (!target) {
    return;
  }
  const active = target.dataset.settingsPane;
  app.settingsTab = active;
  for (const button of elements.settingsTabs.querySelectorAll('[data-settings-tab]')) {
    button.classList.toggle('is-active', button.dataset.settingsTab === active);
  }
  for (const pane of panes) {
    pane.classList.toggle('hidden', pane !== target);
  }
  if (options.activate === false) {
    return;
  }
  if (active === 'passwords') {
    loadPasswords();
  } else if (active === 'extensions') {
    loadExtensions();
  } else if (active === 'browser') {
    loadDefaultBrowser();
  } else if (active === 'general') {
    loadStartupStatus();
  }
}

function setStatus(node, text, error) {
  if (!node) {
    return;
  }
  node.textContent = text || '';
  node.classList.toggle('is-error', Boolean(error));
}

function syncExtensionProfiles() {
  const data = app.data;
  const select = elements.extensionProfileSelect;
  if (!data || !select) {
    return;
  }
  const profiles = data.profiles || [];
  select.replaceChildren();
  if (profiles.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Нет профилей';
    select.append(option);
    select.disabled = true;
    app.extensionProfileId = null;
    return;
  }
  for (const profile of profiles) {
    const option = document.createElement('option');
    option.value = profile.id;
    option.textContent = profile.name;
    select.append(option);
  }
  select.disabled = false;
  if (!profiles.some((profile) => profile.id === app.extensionProfileId)) {
    app.extensionProfileId = profiles[0].id;
  }
  select.value = app.extensionProfileId;
}

async function loadPasswords() {
  const token = ++app.passwordsRequest;
  app.passwordsLoading = true;
  setStatus(elements.passwordsStatus, 'Загрузка паролей...');
  try {
    const result = await api.getPasswords();
    if (token !== app.passwordsRequest) {
      return;
    }
    app.passwordItems = Array.isArray(result.items) ? result.items : [];
    renderPasswords();
  } catch (error) {
    if (token !== app.passwordsRequest) {
      return;
    }
    setStatus(elements.passwordsStatus, error.message, true);
  } finally {
    if (token === app.passwordsRequest) {
      app.passwordsLoading = false;
    }
  }
}

function renderPasswords() {
  const list = elements.passwordsList;
  list.replaceChildren();
  const items = app.passwordItems;
  const emptyStrong = elements.passwordsEmpty.querySelector('strong');
  const emptyText = elements.passwordsEmpty.querySelector('span');
  emptyStrong.textContent = 'Пока нет сохранённых паролей';
  emptyText.textContent =
    'Добавьте запись вручную или импортируйте CSV из другого браузера.';
  elements.passwordsEmpty.classList.toggle('hidden', items.length > 0);
  setStatus(
    elements.passwordsStatus,
    items.length === 0
      ? ''
      : `Сохранено: ${items.length} ${plural(items.length, 'запись', 'записи', 'записей')}. Пароли скрыты до нажатия на значок глаза.`,
  );
  for (const item of items) {
    list.append(createPasswordRow(item));
  }
}

function createPasswordRow(item) {
  const row = el('div', 'password-row');
  row.dataset.id = item.id;
  const main = el('div', 'password-main');
  const site = el('div', 'password-site');
  site.append(iconNode('globe', 14), el('span', null, item.site || 'Сайт'));
  const user = el('div', 'password-user', item.username || 'Без имени пользователя');
  const badges = el('div', 'password-badges');
  if (item.weak) {
    badges.append(el('span', 'password-badge weak', 'Слабый пароль'));
  }
  if (item.reused) {
    badges.append(el('span', 'password-badge reused', 'Повторяется'));
  }
  main.append(site, user, badges);

  const actions = el('div', 'password-actions');
  const reveal = el('button', 'icon-btn');
  reveal.type = 'button';
  reveal.dataset.action = 'reveal';
  reveal.title = 'Показать пароль';
  reveal.setAttribute('aria-label', 'Показать пароль');
  reveal.innerHTML = Icons.svg('eye', 16);
  reveal.addEventListener('click', () => togglePasswordReveal(row, item, reveal));

  const edit = el('button', 'icon-btn');
  edit.type = 'button';
  edit.title = 'Изменить пароль';
  edit.setAttribute('aria-label', 'Изменить пароль');
  edit.innerHTML = Icons.svg('edit', 16);
  edit.addEventListener('click', () => openPasswordModal(item));

  const remove = el('button', 'icon-btn danger');
  remove.type = 'button';
  remove.title = 'Удалить пароль';
  remove.setAttribute('aria-label', 'Удалить пароль');
  remove.innerHTML = Icons.svg('trash', 16);
  remove.addEventListener('click', () => openPasswordDelete(item));
  actions.append(reveal, edit, remove);
  row.append(main, actions);
  return row;
}

async function togglePasswordReveal(row, item, button) {
  const current = row.querySelector('.password-secret');
  if (current) {
    current.remove();
    button.dataset.action = 'reveal';
    button.title = 'Показать пароль';
    button.setAttribute('aria-label', 'Показать пароль');
    button.innerHTML = Icons.svg('eye', 16);
    return;
  }
  button.disabled = true;
  try {
    const secret = await api.revealPassword(item.id);
    if (!row.isConnected) {
      return;
    }
    const value = el('div', 'password-secret', secret);
    row.querySelector('.password-main').append(value);
    button.dataset.action = 'hide';
    button.title = 'Скрыть пароль';
    button.setAttribute('aria-label', 'Скрыть пароль');
    button.innerHTML = Icons.svg('eyeOff', 16);
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function generatePassword() {
  const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*-_=+';
  const values = new Uint32Array(18);
  crypto.getRandomValues(values);
  let result = '';
  for (const value of values) {
    result += alphabet[value % alphabet.length];
  }
  return result;
}

function openPasswordModal(item) {
  const editing = Boolean(item);
  const shell = createModalShell({
    title: editing ? 'Изменить пароль' : 'Новый пароль',
    subtitle: editing
      ? 'Оставьте пароль пустым, чтобы сохранить текущий.'
      : 'Запись попадёт в общее хранилище и будет доступна во всех профилях с общими паролями.',
  });
  const form = document.createElement('form');
  form.noValidate = true;
  form.append(shell.body, shell.foot);
  shell.dialog.append(form);

  const siteField = el('label', 'field');
  siteField.append(el('span', 'field-label', 'Сайт'));
  const siteInput = el('input', 'text-input');
  siteInput.type = 'text';
  siteInput.name = 'site';
  siteInput.maxLength = 255;
  siteInput.placeholder = 'example.com';
  siteInput.autocomplete = 'off';
  siteInput.spellcheck = false;
  siteInput.value = item?.site || '';
  siteField.append(siteInput);

  const userField = el('label', 'field');
  userField.append(el('span', 'field-label', 'Имя пользователя'));
  const userInput = el('input', 'text-input');
  userInput.type = 'text';
  userInput.name = 'username';
  userInput.maxLength = 200;
  userInput.autocomplete = 'off';
  userInput.spellcheck = false;
  userInput.value = item?.username || '';
  userField.append(userInput);

  const passwordField = el('label', 'field');
  passwordField.append(el('span', 'field-label', editing ? 'Новый пароль' : 'Пароль'));
  const passwordRow = el('div', 'password-field-row');
  const passwordInput = el('input', 'text-input');
  passwordInput.type = 'password';
  passwordInput.name = 'password';
  passwordInput.maxLength = 1024;
  passwordInput.autocomplete = editing ? 'off' : 'new-password';
  passwordInput.placeholder = editing ? 'Не менять' : 'Введите пароль';
  const toggle = el('button', 'icon-btn');
  toggle.type = 'button';
  toggle.title = 'Показать пароль';
  toggle.setAttribute('aria-label', 'Показать пароль');
  toggle.innerHTML = Icons.svg('eye', 16);
  toggle.addEventListener('click', () => {
    const visible = passwordInput.type === 'text';
    passwordInput.type = visible ? 'password' : 'text';
    toggle.title = visible ? 'Показать пароль' : 'Скрыть пароль';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.innerHTML = Icons.svg(visible ? 'eye' : 'eyeOff', 16);
  });
  const generate = el('button', 'icon-btn');
  generate.type = 'button';
  generate.title = 'Сгенерировать пароль';
  generate.setAttribute('aria-label', 'Сгенерировать пароль');
  generate.innerHTML = Icons.svg('key', 16);
  generate.addEventListener('click', () => {
    passwordInput.type = 'text';
    passwordInput.value = generatePassword();
    toggle.title = 'Скрыть пароль';
    toggle.setAttribute('aria-label', 'Скрыть пароль');
    toggle.innerHTML = Icons.svg('eyeOff', 16);
  });
  passwordRow.append(passwordInput, generate, toggle);
  passwordField.append(passwordRow);

  const error = el('div', 'form-error');
  shell.body.append(siteField, userField, passwordField, error);

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const submit = el('button', 'btn btn-primary', editing ? 'Сохранить' : 'Добавить');
  submit.type = 'submit';
  shell.foot.append(cancel, submit);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const site = siteInput.value.trim();
    const username = userInput.value.trim();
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
    if (!editing && !passwordInput.value) {
      error.textContent = 'Введите пароль';
      passwordInput.focus();
      return;
    }
    error.textContent = '';
    submit.disabled = true;
    cancel.disabled = true;
    try {
      const result = await api.savePassword({
        id: item?.id,
        site,
        username,
        password: passwordInput.value,
      });
      app.passwordItems = Array.isArray(result.items) ? result.items : app.passwordItems;
      renderPasswords();
      shell.close();
      showToast(editing ? 'Пароль обновлён' : 'Пароль сохранён');
    } catch (failure) {
      error.textContent = failure.message;
      submit.disabled = false;
      cancel.disabled = false;
    }
  });

  siteInput.focus();
}

function openPasswordDelete(item) {
  const shell = createModalShell({
    title: 'Удалить пароль?',
    subtitle: 'Запись будет удалена из общего хранилища.',
  });
  const warning = el('div', 'modal-warning');
  warning.append(iconNode('warning', 18));
  warning.append(
    el('span', null, `Удалить пароль для ${item.site} (${item.username})? Действие нельзя отменить.`),
  );
  const error = el('div', 'form-error');
  shell.body.append(warning, error);
  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const remove = el('button', 'btn btn-danger', 'Удалить');
  remove.type = 'button';
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    cancel.disabled = true;
    try {
      const result = await api.removePassword(item.id);
      app.passwordItems = Array.isArray(result.items) ? result.items : [];
      renderPasswords();
      shell.close();
      showToast('Пароль удалён');
    } catch (failure) {
      error.textContent = failure.message;
      remove.disabled = false;
      cancel.disabled = false;
    }
  });
  shell.foot.append(cancel, remove);
}

async function importPasswords() {
  elements.importPasswordsBtn.disabled = true;
  try {
    const result = await api.importPasswords();
    if (result.canceled) {
      return;
    }
    app.passwordItems = Array.isArray(result.items) ? result.items : app.passwordItems;
    renderPasswords();
    showToast(
      `Импорт: добавлено ${result.imported}, обновлено ${result.updated}, пропущено ${result.skipped}`,
    );
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    elements.importPasswordsBtn.disabled = false;
  }
}

async function exportPasswords() {
  elements.exportPasswordsBtn.disabled = true;
  try {
    const result = await api.exportPasswords();
    if (!result.canceled) {
      showToast('Пароли экспортированы в CSV');
    }
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    elements.exportPasswordsBtn.disabled = false;
  }
}

async function loadDefaultBrowser() {
  const token = ++app.defaultBrowserRequest;
  try {
    const status = await api.getDefaultBrowserStatus();
    if (token !== app.defaultBrowserRequest) {
      return;
    }
    app.defaultBrowser = status;
    renderDefaultBrowser();
  } catch (error) {
    if (token !== app.defaultBrowserRequest) {
      return;
    }
    elements.defaultBrowserStatus.className = 'status-line is-error';
    elements.defaultBrowserStatus.textContent = error.message;
    elements.defaultBrowserNote.textContent =
      'Не удалось проверить связь с Windows. Это не мешает работать с профилями.';
  }
}

function renderDefaultBrowser() {
  const status = app.defaultBrowser;
  if (!status) {
    return;
  }
  let text = '';
  let tone = '';
  if (status.isDefault) {
    text = 'Cerberus выбран браузером по умолчанию для ссылок http и https.';
    tone = 'is-ok';
  } else if (status.reason === 'portable') {
    text =
      'Портативная сборка не регистрируется в Windows. Установите обычную версию, чтобы добавить Cerberus в список браузеров.';
    tone = 'is-warning';
  } else if (status.reason === 'dev') {
    text = 'Доступно в установленной сборке.';
    tone = 'is-warning';
  } else if (status.reason === 'not-registered') {
    text =
      'Cerberus не зарегистрирован в приложениях Windows. Переустановите сборку или откройте параметры приложений по умолчанию.';
    tone = 'is-error';
  } else if (status.reason === 'unsupported') {
    text = 'Регистрация браузера по умолчанию поддерживается только в Windows.';
    tone = 'is-warning';
  } else {
    text =
      'Cerberus зарегистрирован, но Windows использует другой браузер для http и https. Выберите Cerberus в параметрах приложений по умолчанию.';
    tone = 'is-warning';
  }
  elements.defaultBrowserStatus.className = `status-line ${tone}`.trim();
  elements.defaultBrowserStatus.textContent = text;
  elements.defaultBrowserNote.textContent =
    'Cerberus открывает настройки Windows и не меняет выбор автоматически.';
}

async function openDefaultApps() {
  elements.openDefaultAppsBtn.disabled = true;
  try {
    await api.openDefaultApps();
    showToast('Открыты параметры приложений по умолчанию Windows');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    elements.openDefaultAppsBtn.disabled = false;
  }
}

function renderStartupStatus(status = app.startup) {
  const toggle = elements.startupToggle;
  const state = elements.startupState;
  if (!toggle || !state) {
    return;
  }
  if (!status) {
    toggle.checked = false;
    toggle.disabled = true;
    state.textContent = 'Проверяем состояние автозапуска Windows...';
    state.classList.remove('is-error');
    return;
  }
  if (status.available !== true) {
    toggle.checked = false;
    toggle.disabled = true;
    if (status.reason === 'portable') {
      state.textContent =
        'Доступно в установленной версии Windows. Портативная сборка не добавляет запись в автозагрузку.';
    } else if (status.reason === 'unsupported') {
      state.textContent = 'Автозапуск при входе поддерживается только в Windows.';
    } else {
      state.textContent = 'Доступно в установленной версии Windows.';
    }
    state.classList.remove('is-error');
    return;
  }
  if (status.reason === 'read-error') {
    toggle.checked = false;
    toggle.disabled = true;
    state.textContent =
      'Не удалось проверить автозапуск Windows. Значение не изменено, попробуйте открыть настройки позже.';
    state.classList.add('is-error');
    return;
  }
  toggle.disabled = false;
  toggle.checked = status.enabled === true;
  if (toggle.checked) {
    state.textContent =
      'Cerberus запускается при входе в Windows и открывает выбор профилей. Переключатель совпадает с Диспетчером задач.';
  } else if (status.registered) {
    state.textContent =
      'Запуск при входе выключен. Запись остаётся в Диспетчере задач, её можно включить там или здесь.';
  } else {
    state.textContent =
      'Запуск при входе выключен. Включите переключатель, чтобы добавить Cerberus в автозагрузку Windows.';
  }
  state.classList.remove('is-error');
}

async function loadStartupStatus() {
  const token = ++app.startupRequest;
  try {
    const status = await api.getStartupStatus();
    if (token !== app.startupRequest) {
      return;
    }
    app.startup = status;
    if (app.data) {
      app.data.settings.startup = status;
    }
    renderStartupStatus(status);
  } catch (error) {
    if (token !== app.startupRequest) {
      return;
    }
    elements.startupToggle.checked = false;
    elements.startupToggle.disabled = true;
    elements.startupState.textContent = error.message;
    elements.startupState.classList.add('is-error');
  }
}

async function setStartupEnabled(value) {
  const toggle = elements.startupToggle;
  toggle.disabled = true;
  try {
    const status = await api.setStartupEnabled(value);
    app.startup = status;
    if (app.data) {
      app.data.settings.startup = status;
    }
    renderStartupStatus(status);
  } catch (error) {
    showToast(error.message, 'error');
    await loadStartupStatus();
  }
}

async function saveFreezeSettings(showFeedback) {
  const whitelist = elements.freezeWhitelistInput.value
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
  elements.freezeWhitelistSave.disabled = true;
  try {
    await api.setFreezeSettings({
      tabFreezeMinutes: Number(elements.tabFreezeSelect.value),
      freezePinnedTabs: elements.freezePinnedToggle.checked,
      freezeWhitelist: [...new Set(whitelist)],
    });
    if (showFeedback) {
      showToast('Список сайтов сохранён');
    }
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    elements.freezeWhitelistSave.disabled = false;
  }
}

async function loadExtensions() {
  const profiles = app.data?.profiles || [];
  if (profiles.length === 0) {
    app.extensions = null;
    app.extensionsLoading = false;
    renderExtensions();
    return;
  }
  if (!profiles.some((profile) => profile.id === app.extensionProfileId)) {
    app.extensionProfileId = profiles[0].id;
  }
  const profileId = app.extensionProfileId;
  const token = ++app.extensionsRequest;
  app.extensionsLoading = true;
  setStatus(elements.extensionsStatus, 'Загрузка расширений...');
  renderExtensions();
  try {
    const result = await api.getExtensions(profileId);
    if (token !== app.extensionsRequest || app.extensionProfileId !== profileId) {
      return;
    }
    applyExtensionsSnapshot(result);
  } catch (error) {
    if (token !== app.extensionsRequest) {
      return;
    }
    setStatus(elements.extensionsStatus, error.message, true);
  } finally {
    if (token === app.extensionsRequest) {
      app.extensionsLoading = false;
    }
  }
}

function applyExtensionsSnapshot(snapshot) {
  if (!snapshot) {
    return;
  }
  if (
    snapshot.profileId &&
    app.extensionProfileId &&
    snapshot.profileId !== app.extensionProfileId
  ) {
    return;
  }
  app.extensions = snapshot;
  if (!app.extensionProfileId && snapshot.profileId) {
    app.extensionProfileId = snapshot.profileId;
  }
  app.extensionsLoading = false;
  renderExtensions();
}

function renderExtensions() {
  syncExtensionProfiles();
  const hasProfiles = (app.data?.profiles || []).length > 0;
  const snapshot = app.extensions;
  const installed =
    snapshot && snapshot.profileId === app.extensionProfileId ? snapshot.installed || [] : [];
  const shared =
    snapshot && snapshot.profileId === app.extensionProfileId ? snapshot.shared || [] : [];
  const sharedIds = new Set(shared.map((extension) => extension.id));

  elements.extensionsList.replaceChildren();
  elements.sharedExtensionsList.replaceChildren();
  elements.extensionsProfileSummary.textContent = hasProfiles
    ? 'Установка, включение и закрепление действуют только для выбранного профиля.'
    : 'Сначала создайте профиль, чтобы устанавливать расширения.';
  elements.extensionsInstallNote.textContent = hasProfiles
    ? 'Папка, файл ZIP или CRX и Chrome Web Store.'
    : 'Установка станет доступна после создания профиля.';
  elements.extensionsInstalledCount.textContent = String(installed.length);
  elements.sharedExtensionsCount.textContent = String(shared.length);

  const installDisabled = !hasProfiles || app.extensionsLoading;
  elements.installExtensionFolder.disabled = installDisabled;
  elements.installExtensionFile.disabled = installDisabled;
  elements.installExtensionStore.disabled = installDisabled;
  elements.extensionStoreInput.disabled = installDisabled;

  if (!hasProfiles) {
    elements.extensionsEmpty.classList.remove('hidden');
    elements.extensionsEmpty.querySelector('strong').textContent = 'Сначала создайте профиль';
    elements.extensionsEmpty.querySelector('span').textContent =
      'Расширения устанавливаются в выбранный профиль. После создания профиля вернитесь в этот раздел.';
    elements.sharedExtensionsEmpty.classList.remove('hidden');
    setStatus(elements.extensionsStatus, '');
    return;
  }

  elements.extensionsEmpty.classList.toggle('hidden', installed.length > 0);
  elements.extensionsEmpty.querySelector('strong').textContent = 'Расширения не установлены';
  elements.extensionsEmpty.querySelector('span').textContent =
    'Установите расширение в этот профиль или примените общий набор.';
  for (const extension of installed) {
    elements.extensionsList.append(createExtensionRow(extension, sharedIds));
  }

  elements.sharedExtensionsEmpty.classList.toggle('hidden', shared.length > 0);
  for (const extension of shared) {
    elements.sharedExtensionsList.append(createSharedExtensionRow(extension));
  }
  if (!app.extensionsLoading) {
    setStatus(elements.extensionsStatus, '');
  }
}

function extensionPermissionChips(extension) {
  const wrap = el('div', 'extension-permissions');
  const permissions = Array.isArray(extension.permissions) ? extension.permissions : [];
  if (permissions.length === 0) {
    wrap.append(el('span', 'chip', 'Без дополнительных разрешений'));
    return wrap;
  }
  for (const permission of permissions.slice(0, 8)) {
    wrap.append(el('span', 'chip', permission));
  }
  if (permissions.length > 8) {
    wrap.append(el('span', 'chip', `+${permissions.length - 8}`));
  }
  return wrap;
}

function extensionIconElement(extension) {
  const wrap = el('div', 'extension-icon');
  const dataUrl = typeof extension.icon === 'string' ? extension.icon : '';
  if (/^data:image\/(?:png|jpeg|webp|gif|bmp|x-icon);base64,/i.test(dataUrl)) {
    const image = document.createElement('img');
    image.src = dataUrl;
    image.alt = '';
    image.draggable = false;
    image.addEventListener('error', () => {
      wrap.replaceChildren();
      wrap.innerHTML = Icons.svg('puzzle', 19);
    });
    wrap.append(image);
    return wrap;
  }
  wrap.innerHTML = Icons.svg('puzzle', 19);
  return wrap;
}

function extensionState(extension, withError) {
  const state = el('span', 'ext-state');
  if (withError && extension.error) {
    state.classList.add('is-error');
    state.textContent = 'Ошибка';
    return state;
  }
  state.classList.toggle('is-enabled', Boolean(extension.enabled));
  state.textContent = extension.enabled ? 'Включено' : 'Отключено';
  return state;
}

function extensionSummary(extension, state, inShared) {
  const main = el('div', 'extension-main');
  const titleLine = el('div', 'ext-title-line');
  titleLine.append(el('h3', null, extension.name || 'Расширение'));
  if (state) {
    titleLine.append(state);
  }
  main.append(titleLine);

  const parts = [`Версия ${extension.version || '0'}`];
  if (extension.manifestVersion) {
    parts.push(`Manifest V${extension.manifestVersion}`);
  }
  if (inShared) {
    parts.push('Общий набор');
  }
  main.append(el('div', 'extension-meta', parts.join(' · ')));
  if (extension.description) {
    main.append(el('p', 'extension-desc', extension.description));
  }
  main.append(extensionPermissionChips(extension));
  if (extension.error) {
    main.append(el('div', 'extension-error', `Ошибка загрузки: ${extension.error}`));
  } else if (!extension.action?.canLaunch && extension.action?.reason) {
    main.append(el('p', 'extension-unavailable', extension.action.reason));
  }
  return main;
}

function createExtensionRow(extension, sharedIds) {
  const row = el('article', `extension-row${extension.enabled ? '' : ' is-disabled'}`);
  row.dataset.id = extension.id;

  const head = el('div', 'ext-card-head');
  head.append(
    extensionIconElement(extension),
    extensionSummary(extension, extensionState(extension, false), sharedIds && sharedIds.has(extension.id)),
  );
  const toggle = document.createElement('label');
  toggle.className = 'switch ext-card-switch';
  toggle.title = extension.enabled ? 'Отключить расширение' : 'Включить расширение';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = Boolean(extension.enabled);
  input.addEventListener('change', () => toggleExtension(extension, input));
  toggle.append(input, el('span', 'switch-track'));
  head.append(toggle);
  row.append(head);

  const actions = el('div', 'extension-actions');
  const primary = el('div', 'ext-action-group');
  if (extension.error) {
    primary.append(extensionAction('retry', 'Повторить', () => retryExtension(extension)));
  }
  if (extension.action?.canLaunch) {
    primary.append(
      extensionAction(
        'launch',
        extension.action.kind === 'options' ? 'Открыть настройки' : 'Открыть расширение',
        () => launchExtension(extension),
      ),
    );
  }
  primary.append(
    extensionAction(
      'pin',
      extension.pinned ? 'Открепить в профиле' : 'Закрепить в профиле',
      () => pinExtension(extension),
    ),
  );
  primary.append(
    extensionAction('apply', 'Применить ко всем', () => applyExtensionToAll(extension)),
  );
  actions.append(primary);

  if (sharedIds && sharedIds.has(extension.id)) {
    const updates = el('div', 'ext-action-group');
    updates.append(
      extensionAction('update-store', 'Обновить из Store', () => updateExtensionFromStore(extension)),
    );
    updates.append(
      extensionAction('update-file', 'Обновить из файла', () => updateExtensionFromFile(extension)),
    );
    actions.append(updates);
  }

  const danger = el('div', 'ext-action-group is-danger');
  danger.append(extensionAction('remove', 'Удалить из профиля', () => removeExtension(extension), true));
  actions.append(danger);
  row.append(actions);
  return row;
}

function createSharedExtensionRow(extension) {
  const row = el('article', 'extension-row shared-extension-row');
  row.dataset.id = extension.id;

  const head = el('div', 'ext-card-head');
  head.append(extensionIconElement(extension), extensionSummary(extension, null, true));
  row.append(head);

  const profiles = Array.isArray(extension.profiles) ? extension.profiles : [];
  const list = el('div', 'shared-profiles');
  for (const profile of profiles) {
    const failed = Boolean(profile.error);
    const status = failed
      ? 'ошибка'
      : profile.status === 'installed'
        ? 'включено'
        : profile.status === 'disabled'
          ? 'отключено'
          : 'не установлено';
    const classes = [
      'shared-profile',
      profile.status === 'installed' && !failed ? 'is-installed' : '',
      profile.status === 'disabled' ? 'is-disabled' : '',
      failed ? 'is-error' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const chip = el('span', classes);
    chip.append(el('span', 'shared-profile-dot'));
    chip.append(el('span', null, `${profile.name}: ${status}`));
    if (profile.error) {
      chip.title = profile.error;
    }
    list.append(chip);
  }
  row.append(list);

  const actions = el('div', 'extension-actions');
  const primary = el('div', 'ext-action-group');
  primary.append(
    extensionAction('update-store', 'Обновить из Store', () => updateExtensionFromStore(extension)),
  );
  primary.append(
    extensionAction('update-file', 'Обновить из файла', () => updateExtensionFromFile(extension)),
  );
  primary.append(
    extensionAction('apply', 'Применить ко всем', () => applyExtensionToAll(extension)),
  );
  actions.append(primary);

  const danger = el('div', 'ext-action-group is-danger');
  danger.append(
    extensionAction('remove-shared', 'Убрать из общего набора', () => removeSharedExtension(extension)),
  );
  actions.append(danger);
  row.append(actions);
  return row;
}

function extensionAction(action, label, handler, danger) {
  const button = el('button', `btn btn-secondary${danger ? ' btn-danger' : ''}`, label);
  button.type = 'button';
  button.dataset.action = action;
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

async function toggleExtension(extension, input) {
  input.disabled = true;
  try {
    const result = await api.toggleExtension(
      app.extensionProfileId,
      extension.id,
      input.checked,
    );
    applyExtensionsSnapshot(result);
  } catch (error) {
    input.checked = !input.checked;
    showToast(error.message, 'error');
  } finally {
    input.disabled = false;
  }
}

async function retryExtension(extension) {
  const result = await api.retryExtension(app.extensionProfileId, extension.id);
  applyExtensionsSnapshot(result);
  showToast('Расширение загружено');
}

async function launchExtension(extension) {
  await api.launchExtension(app.extensionProfileId, extension.id);
  showToast(extension.action?.kind === 'options' ? 'Настройки расширения открыты' : 'Расширение открыто');
}

async function pinExtension(extension) {
  const result = extension.pinned
    ? await api.unpinExtension(app.extensionProfileId, extension.id)
    : await api.pinExtension(app.extensionProfileId, extension.id);
  applyExtensionsSnapshot(result);
  showToast(extension.pinned ? 'Расширение откреплено' : 'Расширение закреплено');
}

async function applyExtensionToAll(extension) {
  const result = await api.applyExtensionShared(app.extensionProfileId, extension.id);
  applyExtensionsSnapshot(result);
  showToast('Расширение применено ко всем профилям');
}

async function updateExtensionFromStore(extension) {
  setStatus(elements.extensionsStatus, 'Обновление из Chrome Web Store...');
  const result = await api.updateExtensionStore(app.extensionProfileId, extension.id);
  applyExtensionsSnapshot(result);
  showToast('Расширение обновлено из Store');
}

async function updateExtensionFromFile(extension) {
  setStatus(elements.extensionsStatus, 'Обновление из файла...');
  const result = await api.updateExtensionFile(app.extensionProfileId, extension.id);
  if (result?.canceled) {
    setStatus(elements.extensionsStatus, '');
    return;
  }
  applyExtensionsSnapshot(result);
  showToast('Расширение обновлено из файла');
}

function removeSharedExtension(extension) {
  const shell = createModalShell({
    title: 'Убрать из общего набора?',
    subtitle: 'Расширение останется в профилях, где уже установлено.',
  });
  const warning = el('div', 'modal-warning');
  warning.append(iconNode('warning', 18));
  warning.append(
    el('span', null, `«${extension.name || extension.id}» больше не будет предлагаться профилям.`),
  );
  const error = el('div', 'form-error');
  shell.body.append(warning, error);
  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const remove = el('button', 'btn btn-danger', 'Убрать');
  remove.type = 'button';
  remove.dataset.action = 'confirm-shared-remove';
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    cancel.disabled = true;
    try {
      const result = await api.removeSharedExtension(app.extensionProfileId, extension.id);
      applyExtensionsSnapshot(result);
      shell.close();
      showToast('Расширение убрано из общего набора');
    } catch (failure) {
      error.textContent = failure.message;
      remove.disabled = false;
      cancel.disabled = false;
    }
  });
  shell.foot.append(cancel, remove);
}

function removeExtension(extension) {
  const shell = createModalShell({
    title: 'Удалить расширение?',
    subtitle: 'Расширение будет удалено из выбранного профиля.',
  });
  const warning = el('div', 'modal-warning');
  warning.append(iconNode('warning', 18));
  warning.append(el('span', null, `Удалить «${extension.name || extension.id}» из профиля?`));
  const error = el('div', 'form-error');
  shell.body.append(warning, error);
  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const remove = el('button', 'btn btn-danger', 'Удалить');
  remove.type = 'button';
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    cancel.disabled = true;
    try {
      const result = await api.removeExtension(app.extensionProfileId, extension.id);
      applyExtensionsSnapshot(result);
      shell.close();
      showToast('Расширение удалено');
    } catch (failure) {
      error.textContent = failure.message;
      remove.disabled = false;
      cancel.disabled = false;
    }
  });
  shell.foot.append(cancel, remove);
}

async function installExtension(kind) {
  if (!app.extensionProfileId) {
    showToast('Сначала создайте профиль', 'error');
    return;
  }
  setStatus(elements.extensionsStatus, 'Установка расширения...');
  try {
    const result = await api.installExtension(app.extensionProfileId, kind);
    if (result.canceled) {
      setStatus(elements.extensionsStatus, '');
      return;
    }
    applyExtensionsSnapshot(result);
    showToast('Расширение установлено');
  } catch (error) {
    setStatus(elements.extensionsStatus, error.message, true);
    showToast(error.message, 'error');
  }
}

async function installExtensionFromStore() {
  const input = elements.extensionStoreInput.value.trim();
  if (!input) {
    showToast('Укажите ссылку или идентификатор расширения', 'error');
    elements.extensionStoreInput.focus();
    return;
  }
  if (!app.extensionProfileId) {
    showToast('Сначала создайте профиль', 'error');
    return;
  }
  elements.installExtensionStore.disabled = true;
  setStatus(elements.extensionsStatus, 'Загрузка из Chrome Web Store...');
  try {
    const result = await api.installExtensionFromStore(app.extensionProfileId, input);
    applyExtensionsSnapshot(result);
    elements.extensionStoreInput.value = '';
    showToast('Расширение установлено из Store');
  } catch (error) {
    setStatus(elements.extensionsStatus, error.message, true);
    showToast(error.message, 'error');
  } finally {
    elements.installExtensionStore.disabled = false;
  }
}

function registerSettingsSection({ id, label, icon, render }) {
  const slug = String(id || '').trim();
  if (!/^[a-z0-9-]{1,40}$/.test(slug) || !label) {
    throw new Error('Некорректный раздел настроек');
  }
  if (document.querySelector(`[data-settings-pane="${slug}"]`)) {
    throw new Error('Раздел настроек уже существует');
  }
  const pane = el('section', 'settings-pane hidden');
  pane.id = `settings-${slug}`;
  pane.dataset.settingsPane = slug;
  if (typeof render === 'function') {
    render(pane);
  }
  const container = elements.settingsBlockerSlot?.parentElement;
  if (container) {
    container.insertBefore(pane, elements.settingsBlockerSlot);
  } else {
    document.querySelector('#view-settings')?.append(pane);
  }
  const button = el('button', 'settings-tab');
  button.type = 'button';
  button.dataset.settingsTab = slug;
  const iconSlot = el('span');
  iconSlot.dataset.icon = icon || 'settings';
  iconSlot.dataset.iconSize = '15';
  const labelSlot = el('span');
  labelSlot.textContent = String(label);
  button.append(iconSlot, labelSlot);
  hydrateIcons(button);
  button.addEventListener('click', () => setSettingsTab(slug));
  elements.settingsTabs.append(button);
  return { pane, button, show: () => setSettingsTab(slug) };
}

window.CerberusSettings = {
  registerSection: registerSettingsSection,
  showSection: (id) => setSettingsTab(id),
  anchor: () => elements.settingsBlockerSlot,
};


function createModalShell({ title, subtitle, width }) {
  closeModal();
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
  const closeButton = el('button', 'icon-btn');
  closeButton.type = 'button';
  closeButton.title = 'Закрыть';
  closeButton.setAttribute('aria-label', 'Закрыть');
  closeButton.innerHTML = Icons.svg('close', 17);
  head.append(titleBox, closeButton);
  const body = el('div', 'modal-body');
  const foot = el('div', 'modal-foot');
  dialog.append(head, body, foot);
  backdrop.append(dialog);

  const shell = { backdrop, dialog, head, body, foot, close: null, onClose: null };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    if (app.modalClose === close) {
      app.modalClose = null;
    }
    if (typeof shell.onClose === 'function') {
      shell.onClose();
    }
  };
  shell.close = close;
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };
  closeButton.addEventListener('click', close);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) {
      close();
    }
  });
  document.addEventListener('keydown', onKey);
  app.modalClose = close;
  elements.modalRoot.append(backdrop);
  requestAnimationFrame(() => {
    const focusable = dialog.querySelector('input, select, button');
    if (focusable) {
      focusable.focus();
    }
  });
  return shell;
}

function closeModal() {
  if (app.modalClose) {
    app.modalClose();
  }
}

function openProfileModal(profile) {
  const editing = Boolean(profile);
  let selectedColor = catalog.normalizeColorId(profile?.color);
  let selectedIcon = catalog.normalizeIconId(profile?.icon);
  let selectedType = profile?.type === 'burn' ? 'burn' : 'normal';
  const shell = createModalShell({
    title: editing ? 'Изменить профиль' : 'Новый профиль',
    subtitle: editing
      ? 'Название, цвет и аватар видны в менеджере и в окне браузера.'
      : 'Профиль получит отдельные cookies, входы, историю, закладки и расширения.',
  });

  const form = document.createElement('form');
  form.noValidate = true;
  form.append(shell.body, shell.foot);
  shell.dialog.append(form);

  const nameField = el('label', 'field');
  const nameLabel = el('span', 'field-label', 'Название');
  const nameInput = el('input', 'text-input');
  nameInput.type = 'text';
  nameInput.maxLength = 40;
  nameInput.placeholder = 'Например, Работа';
  nameInput.value = profile?.name || '';
  nameInput.autocomplete = 'off';
  nameField.append(nameLabel, nameInput);

  const colorBlock = el('div');
  colorBlock.append(el('span', 'field-label', 'Цвет'));
  const colorRow = el('div', 'color-row');
  for (const color of catalog.PROFILE_COLORS) {
    const swatch = el('button', `color-swatch${color.id === selectedColor ? ' is-active' : ''}`);
    swatch.type = 'button';
    swatch.style.background = color.value;
    swatch.title = color.label;
    swatch.setAttribute('aria-label', color.label);
    swatch.addEventListener('click', () => {
      selectedColor = color.id;
      for (const item of colorRow.querySelectorAll('.color-swatch')) {
        item.classList.toggle('is-active', item === swatch);
      }
    });
    colorRow.append(swatch);
  }
  colorBlock.append(colorRow);

  const iconBlock = el('div');
  iconBlock.append(el('span', 'field-label', 'Аватар'));
  const iconGrid = el('div', 'icon-grid');
  for (const icon of catalog.PROFILE_ICONS) {
    const choice = el('button', `icon-choice${icon.id === selectedIcon ? ' is-active' : ''}`);
    choice.type = 'button';
    choice.title = icon.label;
    choice.setAttribute('aria-label', icon.label);
    choice.innerHTML =
      icon.id === 'letter'
        ? Icons.profileLetter(nameInput.value || 'C', 18)
        : Icons.profileIcon(icon.id, 18);
    choice.addEventListener('click', () => {
      selectedIcon = icon.id;
      for (const item of iconGrid.querySelectorAll('.icon-choice')) {
        item.classList.toggle('is-active', item === choice);
      }
      if (selectedIcon === 'letter') {
        refreshLetterChoice();
      }
    });
    iconGrid.append(choice);
  }
  iconBlock.append(iconGrid);

  const refreshLetterChoice = () => {
    const letterChoice = [...iconGrid.querySelectorAll('.icon-choice')].find(
      (item) => item.title === 'Буква названия',
    );
    if (letterChoice) {
      letterChoice.innerHTML = Icons.profileLetter(nameInput.value || 'C', 18);
    }
  };
  nameInput.addEventListener('input', refreshLetterChoice);

  const typeBlock = el('div');
  typeBlock.append(el('span', 'field-label', 'Тип профиля'));
  if (editing) {
    const note = el('div', 'type-note');
    if (selectedType === 'burn') {
      note.append(typeBadge());
    } else {
      const badge = el('span', 'type-badge');
      badge.style.background = 'var(--accent-soft)';
      badge.style.color = 'var(--accent)';
      badge.textContent = 'Обычный';
      note.append(badge);
    }
    note.append(
      el(
        'span',
        null,
        selectedType === 'burn'
          ? 'История, cookies и кэш удаляются при закрытии. Пароли, закладки и расширения остаются.'
          : 'История, cookies и кэш сохраняются между запусками.',
      ),
    );
    typeBlock.append(note);
  } else {
    const choices = el('div', 'type-choices');
    for (const type of catalog.PROFILE_TYPES) {
      const choice = el('button', `type-choice${type.id === selectedType ? ' is-active' : ''}`);
      choice.type = 'button';
      const icon = el('span', 'type-choice-icon');
      icon.innerHTML = Icons.svg(type.id === 'burn' ? 'fire' : 'user', 17);
      const text = el('span', 'type-choice-text');
      text.append(el('strong', null, type.label), el('span', null, type.description));
      choice.append(icon, text);
      choice.addEventListener('click', () => {
        selectedType = type.id;
        for (const item of choices.querySelectorAll('.type-choice')) {
          item.classList.toggle('is-active', item === choice);
        }
      });
      choices.append(choice);
    }
    typeBlock.append(choices);
  }

  const error = el('div', 'form-error');
  shell.body.append(nameField, colorBlock, iconBlock, typeBlock, error);

  if (editing) {
    const folderButton = el('button', 'btn btn-ghost');
    folderButton.type = 'button';
    folderButton.innerHTML = `${Icons.svg('folder', 16)}<span>Открыть папку профиля</span>`;
    folderButton.addEventListener('click', async () => {
      try {
        await api.openProfileFolder(profile.id);
      } catch (failure) {
        showToast(failure.message, 'error');
      }
    });
    shell.body.append(folderButton);
  }

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const submit = el('button', 'btn btn-primary', editing ? 'Сохранить' : 'Создать профиль');
  submit.type = 'submit';
  shell.foot.append(cancel, submit);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    if (!name) {
      error.textContent = 'Введите название профиля';
      nameInput.focus();
      return;
    }
    error.textContent = '';
    submit.disabled = true;
    cancel.disabled = true;
    try {
      if (editing) {
        await api.updateProfile({
          id: profile.id,
          name,
          color: selectedColor,
          icon: selectedIcon,
        });
      } else {
        await api.createProfile({
          name,
          color: selectedColor,
          icon: selectedIcon,
          type: selectedType,
        });
      }
      shell.close();
      showToast(editing ? 'Профиль обновлён' : 'Профиль создан');
    } catch (failure) {
      error.textContent = failure.message;
      submit.disabled = false;
      cancel.disabled = false;
    }
  });

  nameInput.focus();
  nameInput.select();
}

function openDeleteModal(profile) {
  const shell = createModalShell({
    title: 'Удалить профиль?',
    subtitle: 'Действие нельзя отменить.',
  });
  const warning = el('div', 'modal-warning');
  warning.append(iconNode('warning', 18));
  warning.append(
    el(
      'span',
      null,
      `Удалить профиль «${profile.name}»? История, закладки и данные сайтов будут удалены. Общие пароли останутся в других профилях.`,
    ),
  );
  const note = el(
    'p',
    'panel-note',
    profile.openWindows > 0
      ? 'Открытые окна этого профиля будут закрыты. Если есть незавершённые загрузки, браузер предложит подождать или прервать их.'
      : 'Файлы профиля и данные сессии Chromium будут удалены с этого компьютера.',
  );
  const label = el('label', 'check-row');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  label.append(checkbox, el('span', null, 'Я понимаю, что данные профиля будут удалены'));
  const error = el('div', 'form-error');
  shell.body.append(warning, note, label, error);

  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const remove = el('button', 'btn btn-danger', 'Удалить профиль');
  remove.type = 'button';
  remove.disabled = true;
  checkbox.addEventListener('change', () => {
    remove.disabled = !checkbox.checked;
  });
  remove.addEventListener('click', async () => {
    error.textContent = '';
    remove.disabled = true;
    cancel.disabled = true;
    try {
      const removed = await api.deleteProfile(profile.id);
      if (removed === false) {
        error.textContent = 'Удаление отменено: есть незавершённые загрузки.';
        remove.disabled = false;
        cancel.disabled = false;
        return;
      }
      shell.close();
      showToast('Профиль удалён');
    } catch (failure) {
      error.textContent = failure.message;
      remove.disabled = false;
      cancel.disabled = false;
    }
  });
  shell.foot.append(cancel, remove);
}

function openQuitModal() {
  const shell = createModalShell({
    title: 'Выйти из Cerberus?',
    subtitle: 'Все окна браузера будут закрыты.',
  });
  shell.body.append(
    el(
      'p',
      'panel-note',
      'Открытые окна и вкладки сохранятся в сессиях профилей. Сгорающие профили удалят историю, cookies и кэш. Огнеупорные сайты сохранят вход.',
    ),
  );
  const cancel = el('button', 'btn btn-secondary', 'Отмена');
  cancel.type = 'button';
  cancel.addEventListener('click', shell.close);
  const quit = el('button', 'btn btn-danger', 'Выйти');
  quit.type = 'button';
  quit.addEventListener('click', async () => {
    try {
      await api.quit();
      shell.close();
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
  shell.foot.append(cancel, quit);
}

function bind() {
  elements.toastRoot = byId('toastRoot');
  elements.modalRoot = byId('modalRoot');
  elements.profilesGrid = byId('profilesGrid');
  elements.emptyState = byId('emptyState');
  elements.emptyTitle = byId('emptyTitle');
  elements.emptyText = byId('emptyText');
  elements.emptyCreateBtn = byId('emptyCreateBtn');
  elements.profilesSubtitle = byId('profilesSubtitle');
  elements.migrationBanner = byId('migrationBanner');
  elements.migrationText = byId('migrationText');
  elements.migrationClose = byId('migrationClose');
  elements.sidebarDataPath = byId('sidebarDataPath');
  elements.appearancePaletteGrid = byId('appearancePaletteGrid');
  elements.appearanceNew = byId('appearanceNew');
  elements.appearanceEdit = byId('appearanceEdit');
  elements.appearanceDelete = byId('appearanceDelete');
  elements.appearanceImport = byId('appearanceImport');
  elements.appearanceExport = byId('appearanceExport');
  elements.appearanceReset = byId('appearanceReset');
  elements.appearanceIconPackGrid = byId('appearanceIconPackGrid');
  elements.appearanceImportIcons = byId('appearanceImportIcons');
  elements.appearanceExportIcons = byId('appearanceExportIcons');
  elements.appearanceDeleteIcons = byId('appearanceDeleteIcons');
  elements.iconScaleSelect = byId('iconScaleSelect');
  elements.animationsToggle = byId('animationsToggle');
  elements.tabIconsToggle = byId('tabIconsToggle');
  elements.searchEngineSelect = byId('searchEngineSelect');
  elements.keepPickerOpen = byId('keepPickerOpen');
  elements.pickerState = byId('pickerState');
  elements.startupToggle = byId('startupToggle');
  elements.startupState = byId('startupState');
  elements.settingsDataPath = byId('settingsDataPath');
  elements.settingsChangeData = byId('settingsChangeData');
  elements.settingsDataChangeNote = byId('settingsDataChangeNote');
  elements.settingsTabs = byId('settingsTabs');
  elements.settingsBlockerSlot = byId('settingsBlockerSlot');
  elements.externalLinkModeSelect = byId('externalLinkModeSelect');
  elements.bookmarksBarToggle = byId('bookmarksBarToggle');
  elements.tabFreezeSelect = byId('tabFreezeSelect');
  elements.freezePinnedToggle = byId('freezePinnedToggle');
  elements.freezeWhitelistInput = byId('freezeWhitelistInput');
  elements.freezeWhitelistSave = byId('freezeWhitelistSave');
  elements.defaultBrowserNote = byId('defaultBrowserNote');
  elements.defaultBrowserStatus = byId('defaultBrowserStatus');
  elements.openDefaultAppsBtn = byId('openDefaultAppsBtn');
  elements.addPasswordBtn = byId('addPasswordBtn');
  elements.importPasswordsBtn = byId('importPasswordsBtn');
  elements.exportPasswordsBtn = byId('exportPasswordsBtn');
  elements.passwordsStatus = byId('passwordsStatus');
  elements.passwordsList = byId('passwordsList');
  elements.passwordsEmpty = byId('passwordsEmpty');
  elements.extensionProfileSelect = byId('extensionProfileSelect');
  elements.extensionsProfileSummary = byId('extensionsProfileSummary');
  elements.extensionsInstallNote = byId('extensionsInstallNote');
  elements.extensionsInstalledCount = byId('extensionsInstalledCount');
  elements.sharedExtensionsCount = byId('sharedExtensionsCount');
  elements.installExtensionFolder = byId('installExtensionFolder');
  elements.installExtensionFile = byId('installExtensionFile');
  elements.extensionStoreInput = byId('extensionStoreInput');
  elements.installExtensionStore = byId('installExtensionStore');
  elements.extensionsStatus = byId('extensionsStatus');
  elements.extensionsList = byId('extensionsList');
  elements.extensionsEmpty = byId('extensionsEmpty');
  elements.sharedExtensionsList = byId('sharedExtensionsList');
  elements.sharedExtensionsEmpty = byId('sharedExtensionsEmpty');
  elements.pendingLinkBanner = byId('pendingLinkBanner');
  elements.pendingLinkText = byId('pendingLinkText');
  elements.pendingLinkDismiss = byId('pendingLinkDismiss');
  elements.aboutVersion = byId('aboutVersion');
  elements.aboutVersions = byId('aboutVersions');
  elements.profileSearch = byId('profileSearch');

  hydrateIcons();

  for (const button of document.querySelectorAll('.nav-item')) {
    button.addEventListener('click', () => setView(button.dataset.view));
  }
  byId('newProfileBtn').addEventListener('click', () => openProfileModal(null));
  elements.emptyCreateBtn.addEventListener('click', () => openProfileModal(null));
  elements.migrationClose.addEventListener('click', () => {
    app.migrationDismissed = true;
    renderAll();
  });
  elements.pendingLinkDismiss.addEventListener('click', () => {
    api.clearPendingLink().catch((error) => showToast(error.message, 'error'));
  });
  for (const button of elements.settingsTabs.querySelectorAll('[data-settings-tab]')) {
    button.addEventListener('click', () => setSettingsTab(button.dataset.settingsTab));
  }
  elements.externalLinkModeSelect.addEventListener('change', async () => {
    try {
      await api.setExternalLinkMode(elements.externalLinkModeSelect.value);
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
  elements.bookmarksBarToggle.addEventListener('change', async () => {
    const value = elements.bookmarksBarToggle.checked;
    elements.bookmarksBarToggle.disabled = true;
    try {
      await api.setBookmarksBar(value);
    } catch (error) {
      elements.bookmarksBarToggle.checked = !value;
      showToast(error.message, 'error');
    } finally {
      elements.bookmarksBarToggle.disabled = false;
    }
  });
  elements.tabFreezeSelect.addEventListener('change', () => saveFreezeSettings());
  elements.freezePinnedToggle.addEventListener('change', () => saveFreezeSettings());
  elements.freezeWhitelistSave.addEventListener('click', () => saveFreezeSettings(true));
  elements.addPasswordBtn.addEventListener('click', () => openPasswordModal(null));
  elements.importPasswordsBtn.addEventListener('click', importPasswords);
  elements.exportPasswordsBtn.addEventListener('click', exportPasswords);
  elements.openDefaultAppsBtn.addEventListener('click', openDefaultApps);
  elements.extensionProfileSelect.addEventListener('change', () => {
    app.extensionProfileId = elements.extensionProfileSelect.value || null;
    app.extensions = null;
    loadExtensions();
  });
  elements.installExtensionFolder.addEventListener('click', () => installExtension('folder'));
  elements.installExtensionFile.addEventListener('click', () => installExtension('file'));
  elements.installExtensionStore.addEventListener('click', installExtensionFromStore);
  elements.extensionStoreInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      installExtensionFromStore();
    }
  });
  elements.profileSearch.addEventListener('input', () => {
    app.query = elements.profileSearch.value;
    renderProfiles();
  });
  elements.profileSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      elements.profileSearch.value = '';
      app.query = '';
      renderProfiles();
    }
  });
  if (elements.appearanceNew) {
    elements.appearanceNew.addEventListener('click', () => {
      if (!app.data) {
        return;
      }
      const active = activePaletteId(app.data);
      const base = appearance.isBuiltinPalette(active) ? active : 'cerberus';
      openPaletteEditor(app.data, base, true);
    });
  }
  if (elements.appearanceEdit) {
    elements.appearanceEdit.addEventListener('click', () => {
      if (!app.data) {
        return;
      }
      const active = activePaletteId(app.data);
      if (appearance.isBuiltinPalette(active)) {
        return;
      }
      openPaletteEditor(app.data, active, false);
    });
  }
  if (elements.appearanceDelete) {
    elements.appearanceDelete.addEventListener('click', async () => {
      if (!app.data) {
        return;
      }
      const active = activePaletteId(app.data);
      if (appearance.isBuiltinPalette(active)) {
        return;
      }
      const theme = themeById(app.data, active);
      const confirmed = await confirmAppearance(
        'Удалить свою палитру?',
        `Палитра «${theme ? theme.name : active}» будет удалена. Интерфейс вернётся к палитре Cerberus.`,
      );
      if (!confirmed) {
        return;
      }
      try {
        await api.deleteTheme(active);
        showToast('Палитра удалена');
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
  if (elements.appearanceImport) {
    elements.appearanceImport.addEventListener('click', async () => {
      elements.appearanceImport.disabled = true;
      try {
        const theme = await api.importTheme();
        if (theme) {
          showToast(`Палитра «${theme.name}» импортирована`);
        }
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        elements.appearanceImport.disabled = false;
      }
    });
  }
  if (elements.appearanceExport) {
    elements.appearanceExport.addEventListener('click', async () => {
      if (!app.data) {
        return;
      }
      elements.appearanceExport.disabled = true;
      try {
        const file = await api.exportTheme(activePaletteId(app.data));
        if (file) {
          showToast('Файл палитры сохранён');
        }
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        elements.appearanceExport.disabled = false;
      }
    });
  }
  if (elements.appearanceReset) {
    elements.appearanceReset.addEventListener('click', async () => {
      const confirmed = await confirmAppearance(
        'Сбросить оформление?',
        'Палитра, набор иконок, размер иконок, анимации и режим темы вернутся к стандартным значениям. Свои палитры и наборы останутся в папке данных.',
        'Сбросить',
      );
      if (!confirmed) {
        return;
      }
      try {
        await api.setAppearance({ resetAppearance: true });
        showToast('Оформление сброшено');
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
  if (elements.appearanceImportIcons) {
    elements.appearanceImportIcons.addEventListener('click', async () => {
      elements.appearanceImportIcons.disabled = true;
      try {
        const pack = await api.importIconPack();
        if (pack) {
          showToast(`Набор «${pack.name}» импортирован`);
        }
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        elements.appearanceImportIcons.disabled = false;
      }
    });
  }
  if (elements.appearanceExportIcons) {
    elements.appearanceExportIcons.addEventListener('click', async () => {
      if (!app.data) {
        return;
      }
      elements.appearanceExportIcons.disabled = true;
      try {
        const file = await api.exportIconPack(app.data.settings.iconPack);
        if (file) {
          showToast('Файл набора иконок сохранён');
        }
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        elements.appearanceExportIcons.disabled = false;
      }
    });
  }
  if (elements.appearanceDeleteIcons) {
    elements.appearanceDeleteIcons.addEventListener('click', async () => {
      if (!app.data) {
        return;
      }
      const packId = app.data.settings.iconPack;
      const pack = (app.data.iconPacks || []).find((item) => item.id === packId);
      if (!pack || pack.builtin) {
        return;
      }
      const confirmed = await confirmAppearance(
        'Удалить свой набор иконок?',
        `Набор «${pack.label}» будет удалён. Интерфейс вернётся к набору Google Material.`,
      );
      if (!confirmed) {
        return;
      }
      try {
        await api.deleteIconPack(packId);
        showToast('Набор иконок удалён');
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
  if (elements.iconScaleSelect) {
    elements.iconScaleSelect.addEventListener('change', async () => {
      try {
        await api.setAppearance({ iconScale: elements.iconScaleSelect.value });
        hydrateIcons();
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
  }
  if (elements.animationsToggle) {
    elements.animationsToggle.addEventListener('change', async () => {
      try {
        await api.setAppearance({ animations: elements.animationsToggle.checked });
      } catch (error) {
        elements.animationsToggle.checked = !elements.animationsToggle.checked;
        showToast(error.message, 'error');
      }
    });
  }
  if (elements.tabIconsToggle) {
    elements.tabIconsToggle.addEventListener('change', async () => {
      try {
        await api.setAppearance({ tabIcons: elements.tabIconsToggle.checked });
      } catch (error) {
        elements.tabIconsToggle.checked = !elements.tabIconsToggle.checked;
        showToast(error.message, 'error');
      }
    });
  }
  elements.searchEngineSelect.addEventListener('change', async () => {
    try {
      await api.setSearchEngine(elements.searchEngineSelect.value);
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
  elements.keepPickerOpen.addEventListener('change', async () => {
    const value = elements.keepPickerOpen.checked;
    elements.keepPickerOpen.disabled = true;
    try {
      await api.setKeepProfilePickerOpen(value);
    } catch (error) {
      elements.keepPickerOpen.checked = !value;
      showToast(error.message, 'error');
    } finally {
      elements.keepPickerOpen.disabled = false;
    }
  });
  elements.startupToggle.addEventListener('change', () => {
    setStartupEnabled(elements.startupToggle.checked);
  });
  window.addEventListener('focus', () => {
    if (app.view === 'settings' && app.settingsTab === 'general') {
      loadStartupStatus();
    }
  });
  byId('openDataFolder').addEventListener('click', () =>
    api.openDataFolder().catch((error) => showToast(error.message, 'error')),
  );
  byId('settingsOpenData').addEventListener('click', () =>
    api.openDataFolder().catch((error) => showToast(error.message, 'error')),
  );
  elements.settingsChangeData.addEventListener('click', () => chooseDataFolder());
  byId('quitBtn').addEventListener('click', openQuitModal);

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', () => {
    if ((app.data?.settings?.theme || 'system') === 'system') {
      applyTheme();
    }
  });

  api.onState(update);
  api.onToast((payload) => {
    if (payload && payload.message) {
      showToast(payload.message, payload.type);
    }
  });
  api.getState().then(update).catch((error) => showToast(error.message, 'error'));
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bind);
} else {
  bind();
}
