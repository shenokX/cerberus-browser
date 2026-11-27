'use strict';

(function initBlockerSettings() {
  const api = window.cerberusManager;
  const settings = window.CerberusSettings;
  const Icons = window.CerberusIcons;
  if (!api || !settings || typeof settings.registerSection !== 'function') return;

  const state = { loaded: false, busy: false, adblock: { enabled: true, available: true }, profiles: [], selectedId: null };
  const nodes = {};

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (key === 'className') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('aria-') || key === 'role') node.setAttribute(key, value);
      else node[key] = value;
    }
    node.append(...children.filter(Boolean));
    return node;
  }
  const currentProfile = () => state.profiles.find((profile) => profile.id === state.selectedId) || null;

  function setStatus(text, isError) {
    nodes.status.textContent = text;
    nodes.status.classList.toggle('is-error', Boolean(isError));
  }
  function setFeedback(text, isError) {
    nodes.feedback.textContent = text || '';
    nodes.feedback.classList.toggle('is-error', Boolean(isError));
  }
  function renderStatus() {
    nodes.status.classList.remove('is-on', 'is-off');
    if (!state.loaded) return setStatus('Загрузка');
    if (!state.adblock.enabled) {
      nodes.status.classList.add('is-off');
      return setStatus('Выключена');
    }
    if (!state.adblock.available) return setStatus('Недоступна', true);
    nodes.status.classList.add('is-on');
    setStatus('Включена');
  }

  function buildPanel(pane) {
    const toggle = h('input', { type: 'checkbox', id: 'adblockEnabled', role: 'switch', 'aria-labelledby': 'adblockEnabledLabel' });
    const status = h('div', { className: 'status-line adblock-state', id: 'adblockState', role: 'status', 'aria-live': 'polite' });
    const profileSelect = h('select', { id: 'adblockProfile' });
    const feedback = h('div', { className: 'list-status exception-feedback', id: 'adblockExceptionsStatus', role: 'status', 'aria-live': 'polite' });
    const list = h('div', { className: 'extension-list', id: 'adblockExceptionsList' });
    const empty = h('div', { className: 'empty-inline hidden' });
    const input = h('input', {
      className: 'text-input', id: 'adblockExceptionInput', type: 'text', autocomplete: 'off',
      spellcheck: false, placeholder: 'example.com', 'aria-label': 'Сайт для исключения',
    });
    const addButton = h('button', { className: 'btn btn-primary', type: 'button', id: 'adblockExceptionAdd', text: 'Добавить' });

    const main = h('section', { className: 'panel panel-wide' },
      h('h2', { text: 'Блокировка рекламы' }),
      h('p', { className: 'panel-note', text: 'Скрывает рекламу и трекеры во всех профилях, кроме сайтов из исключений.' }),
      h('div', { className: 'setting-row setting-row-first' },
        h('div', { className: 'setting-text' },
          h('strong', { id: 'adblockEnabledLabel', text: 'Блокировать рекламу' }),
          h('span', { text: 'Фильтры работают, пока сайт не добавлен в исключения.' })),
        h('div', { className: 'setting-control' },
          status,
          h('label', { className: 'switch' }, toggle, h('span', { className: 'switch-track' })))));

    const panel = h('section', { className: 'panel panel-wide' },
      h('h2', { text: 'Исключения' }),
      h('p', { className: 'panel-note', text: 'Блокировка не действует на сайтах из списка выбранного профиля.' }),
      h('label', { className: 'field profile-select-field profile-select-wide' }, h('span', { text: 'Профиль' }), profileSelect),
      list,
      empty,
      h('div', { className: 'panel-actions' }, h('div', { className: 'inline-install' }, input, addButton)),
      feedback);

    pane.append(h('div', { className: 'settings-grid' }, main, panel));
    Object.assign(nodes, { toggle, status, profileSelect, feedback, list, empty, input, addButton });

    toggle.addEventListener('change', setEnabled);
    profileSelect.addEventListener('change', () => {
      state.selectedId = profileSelect.value || null;
      renderList();
      renderStatus();
    });
    addButton.addEventListener('click', addException);
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      addException();
    });
  }

  function renderProfileSelect() {
    const options = state.profiles.map((profile) => h('option', { value: profile.id, text: profile.name }));
    if (options.length === 0) options.push(h('option', { value: '', text: 'Нет профилей' }));
    nodes.profileSelect.replaceChildren(...options);
    nodes.profileSelect.disabled = state.busy || state.profiles.length === 0;
    nodes.profileSelect.value = state.selectedId || '';
  }
  function renderList() {
    const profile = currentProfile();
    const exceptions = profile ? profile.adblockExceptions : [];
    nodes.list.replaceChildren();
    nodes.empty.textContent = profile
      ? 'Для этого профиля исключений нет.'
      : 'Создайте профиль, чтобы настроить исключения.';
    nodes.empty.classList.toggle('hidden', Boolean(profile) && exceptions.length > 0);

    for (const site of exceptions) {
      const remove = h('button', { className: 'icon-btn danger', type: 'button', title: 'Удалить исключение',
        'aria-label': `Удалить исключение ${site}`, disabled: state.busy,
        innerHTML: Icons ? Icons.svg('trash', 16) : '' });
      remove.addEventListener('click', () => removeException(site));
      const siteText = h('span', { text: site });
      siteText.title = site;
      nodes.list.append(h('div', { className: 'password-row exception-row' },
        h('div', { className: 'password-main' }, h('div', { className: 'password-site' }, siteText)),
        h('div', { className: 'password-actions' }, remove)));
    }

    nodes.input.disabled = !profile;
    nodes.addButton.disabled = state.busy || !profile;
  }

  function render() {
    nodes.toggle.checked = state.adblock.enabled;
    nodes.toggle.disabled = state.busy || !state.loaded;
    renderProfileSelect();
    renderList();
    renderStatus();
  }

  function update(data) {
    if (!data?.settings?.adblock) return;
    state.adblock = data.settings.adblock;
    state.profiles = data.profiles || [];
    state.loaded = true;
    if (!state.profiles.some((profile) => profile.id === state.selectedId)) {
      state.selectedId = state.profiles[0]?.id ?? null;
    }
    render();
  }

  async function setEnabled() {
    if (state.busy) return;
    const enabled = nodes.toggle.checked;
    const previous = state.adblock.enabled;
    state.busy = true;
    render();
    try {
      await api.setAdblockSettings({ enabled });
      state.adblock.enabled = enabled;
      setFeedback('');
    } catch (error) {
      state.adblock.enabled = previous;
      setFeedback(error && error.message ? error.message : 'Не удалось изменить блокировку.', true);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function saveExceptions(profile, exceptions, loadingText) {
    state.busy = true;
    setFeedback(loadingText);
    render();
    try {
      await api.setAdblockSettings({ profileId: profile.id, exceptions });
      profile.adblockExceptions = exceptions;
      return null;
    } catch (error) {
      return error && error.message ? error.message : 'Не удалось сохранить исключения.';
    } finally {
      state.busy = false;
      render();
    }
  }

  async function addException() {
    if (state.busy) return;
    const profile = currentProfile();
    if (!profile) return setFeedback('Сначала создайте профиль.', true);
    const value = nodes.input.value.trim();
    if (!value) {
      setFeedback('Введите адрес сайта.', true);
      return nodes.input.focus();
    }
    const saved = await saveExceptions(profile, [...profile.adblockExceptions, value], 'Добавляем исключение…');
    if (saved) return setFeedback(saved, true);
    nodes.input.value = '';
    setFeedback('Сайт добавлен.');
  }
  async function removeException(site) {
    if (state.busy) return;
    const profile = currentProfile();
    if (!profile) return;
    const exceptions = profile.adblockExceptions.filter((item) => item !== site);
    const error = await saveExceptions(profile, exceptions, 'Удаляем исключение…');
    if (error) setFeedback(error, true);
    else setFeedback('Исключение удалено.');
  }

  function start() {
    settings.registerSection({ id: 'adblock', label: 'Блокировка рекламы', icon: 'shieldCheck', render: buildPanel });
    render();
    api.onState(update);
    api.getState().then(update).catch((error) => {
      setStatus(error && error.message ? error.message : 'Не удалось загрузить настройки.', true);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
