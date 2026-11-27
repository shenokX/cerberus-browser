'use strict';

(function initCerberusSelect() {
  const instances = new WeakMap();
  let nextId = 0;
  let openState = null;

  function labelFor(select) {
    const aria = select.getAttribute('aria-label');
    if (aria) {
      return aria;
    }
    const labelledBy = select.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || '')
        .join(' ')
        .trim();
      if (text) {
        return text;
      }
    }
    const host = select.closest('label');
    if (host) {
      const clone = host.cloneNode(true);
      clone.querySelectorAll('select, option').forEach((node) => node.remove());
      const text = clone.textContent.replace(/\s+/g, ' ').trim();
      if (text) {
        return text;
      }
    }
    return '';
  }

  function popoverFor(state) {
    if (state.popover) {
      return state.popover;
    }
    const popover = document.createElement('div');
    popover.className = 'cerberus-select-popover';
    popover.id = `${state.id}-listbox`;
    popover.setAttribute('role', 'listbox');
    popover.hidden = true;
    const list = document.createElement('div');
    list.className = 'cerberus-select-list';
    popover.append(list);
    popover.addEventListener('pointerdown', (event) => {
      if (event.target.closest('.cerberus-select-option')) {
        event.preventDefault();
      }
    });
    document.body.append(popover);
    state.popover = popover;
    state.list = list;
    return popover;
  }

  function enabledIndexes(state) {
    const indexes = [];
    for (let index = 0; index < state.select.options.length; index += 1) {
      const option = state.select.options[index];
      if (!option.disabled && !option.hidden) {
        indexes.push(index);
      }
    }
    return indexes;
  }

  function renderOptions(state) {
    const popover = popoverFor(state);
    const list = state.list;
    list.replaceChildren();
    const label = labelFor(state.select);
    if (label) {
      popover.setAttribute('aria-label', label);
    }
    for (let index = 0; index < state.select.options.length; index += 1) {
      const option = state.select.options[index];
      if (option.hidden) {
        continue;
      }
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'cerberus-select-option';
      item.id = `${state.id}-option-${index}`;
      item.dataset.index = String(index);
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', index === state.select.selectedIndex ? 'true' : 'false');
      item.disabled = option.disabled;
      item.textContent = option.label || option.textContent;
      item.addEventListener('pointermove', () => {
        if (!option.disabled) {
          setActive(state, index, false);
        }
      });
      item.addEventListener('click', () => choose(state, index));
      list.append(item);
    }
    if (!list.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'cerberus-select-empty';
      empty.textContent = 'Нет вариантов';
      list.append(empty);
    }
  }

  function setActive(state, index, scroll) {
    const popover = state.popover;
    if (!popover || !state.open) {
      return;
    }
    const indexes = enabledIndexes(state);
    if (!indexes.length) {
      state.active = -1;
      state.select.removeAttribute('aria-activedescendant');
      return;
    }
    if (!indexes.includes(index)) {
      const current = indexes.indexOf(state.active);
      index = current >= 0 ? indexes[Math.max(0, Math.min(indexes.length - 1, current))] : indexes[0];
    }
    state.active = index;
    for (const item of popover.querySelectorAll('.cerberus-select-option')) {
      item.classList.toggle('is-active', Number(item.dataset.index) === index);
    }
    const node = document.getElementById(`${state.id}-option-${index}`);
    if (node) {
      state.select.setAttribute('aria-activedescendant', node.id);
      if (scroll) {
        node.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function position(state) {
    const popover = state.popover;
    if (!popover || !state.open) {
      return;
    }
    const rect = state.select.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 160), window.innerWidth - 16);
    popover.style.width = `${Math.max(120, width)}px`;
    popover.style.left = '0px';
    popover.style.top = '0px';
    const height = popover.offsetHeight;
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - width - 8),
    );
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const needsAbove = below < Math.min(height, 180) && above > below;
    let top = needsAbove ? rect.top - height - 4 : rect.bottom + 4;
    top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - height - 8));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function close(state, options) {
    if (!state || !state.open) {
      return;
    }
    state.open = false;
    if (openState === state) {
      openState = null;
    }
    if (state.popover) {
      state.popover.hidden = true;
    }
    state.select.setAttribute('aria-expanded', 'false');
    state.select.removeAttribute('aria-activedescendant');
    detachGlobals();
    if (options && options.focus) {
      state.select.focus({ preventScroll: true });
    }
  }

  function open(state, options) {
    if (openState && openState !== state) {
      close(openState);
    }
    if (!state || state.open || state.select.disabled || !state.select.isConnected) {
      return;
    }
    renderOptions(state);
    state.open = true;
    openState = state;
    state.popover.hidden = false;
    state.select.setAttribute('aria-expanded', 'true');
    state.select.setAttribute('aria-controls', state.popover.id);
    const indexes = enabledIndexes(state);
    const preferred =
      options && Number.isInteger(options.index)
        ? options.index
        : state.select.selectedIndex >= 0
          ? state.select.selectedIndex
          : indexes[0];
    setActive(state, preferred, false);
    position(state);
    setActive(state, state.active, true);
    attachGlobals();
  }

  function choose(state, index) {
    const option = state.select.options[index];
    if (!option || option.disabled || option.hidden) {
      return;
    }
    const changed = state.select.selectedIndex !== index;
    if (changed) {
      state.select.selectedIndex = index;
      state.select.dispatchEvent(new Event('input', { bubbles: true }));
      state.select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    close(state, { focus: true });
  }

  function moveActive(state, step) {
    const indexes = enabledIndexes(state);
    if (!indexes.length) {
      return;
    }
    const current = indexes.indexOf(state.active);
    const next =
      current < 0
        ? indexes[0]
        : indexes[Math.max(0, Math.min(indexes.length - 1, current + step))];
    setActive(state, next, true);
  }

  function typeahead(state, key) {
    state.search += key.toLocaleLowerCase();
    if (state.searchTimer) {
      clearTimeout(state.searchTimer);
    }
    state.searchTimer = setTimeout(() => {
      state.search = '';
      state.searchTimer = null;
    }, 650);
    const options = [...state.select.options];
    const indexes = enabledIndexes(state);
    const start = indexes.indexOf(state.active);
    const ordered = start >= 0 ? [...indexes.slice(start + 1), ...indexes.slice(0, start + 1)] : indexes;
    const match = ordered.find((index) =>
      (options[index].label || options[index].textContent || '')
        .toLocaleLowerCase()
        .startsWith(state.search),
    );
    if (match !== undefined) {
      setActive(state, match, true);
    }
  }

  function onMouseDown(event) {
    const state = instances.get(event.currentTarget);
    if (!state || event.button !== 0 || state.select.disabled) {
      return;
    }
    event.preventDefault();
    state.select.focus({ preventScroll: true });
    if (state.open) {
      close(state);
    } else {
      open(state);
    }
  }

  function onKeyDown(event) {
    const state = instances.get(event.currentTarget);
    if (!state) {
      return;
    }
    if (event.key === 'Escape') {
      if (state.open) {
        event.preventDefault();
        event.stopPropagation();
        close(state);
      }
      return;
    }
    if (event.key === 'Tab') {
      if (state.open) {
        close(state, { focus: false });
      }
      return;
    }
    if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      if (!state.open) {
        open(state);
      } else {
        moveActive(state, event.key === 'ArrowDown' ? 1 : -1);
      }
      return;
    }
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End' ||
      event.key === 'PageDown' ||
      event.key === 'PageUp'
    ) {
      event.preventDefault();
      if (!state.open) {
        open(state);
        return;
      }
      if (event.key === 'ArrowDown') {
        moveActive(state, 1);
      } else if (event.key === 'ArrowUp') {
        moveActive(state, -1);
      } else if (event.key === 'Home') {
        setActive(state, enabledIndexes(state)[0], true);
      } else if (event.key === 'End') {
        const indexes = enabledIndexes(state);
        setActive(state, indexes[indexes.length - 1], true);
      } else {
        moveActive(state, event.key === 'PageDown' ? 8 : -8);
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!state.open) {
        open(state);
      } else if (state.active >= 0) {
        choose(state, state.active);
      }
      return;
    }
    if (
      state.open &&
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      typeahead(state, event.key);
    }
  }

  function onSelectChange(event) {
    const state = instances.get(event.currentTarget);
    if (state && state.open) {
      renderOptions(state);
      const selected = state.select.selectedIndex;
      setActive(state, selected >= 0 ? selected : state.active, true);
      position(state);
    }
  }

  function onSelectBlur(event) {
    const state = instances.get(event.currentTarget);
    if (!state) {
      return;
    }
    state.blurTimer = setTimeout(() => {
      state.blurTimer = null;
      if (state.open && document.activeElement !== state.select) {
        close(state, { focus: false });
      }
    }, 0);
  }

  function destroy(state) {
    if (!state || state.destroyed) {
      return;
    }
    state.destroyed = true;
    if (state.open) {
      close(state, { focus: false });
    } else if (openState === state) {
      openState = null;
    }
    if (state.blurTimer) {
      clearTimeout(state.blurTimer);
      state.blurTimer = null;
    }
    if (state.searchTimer) {
      clearTimeout(state.searchTimer);
      state.searchTimer = null;
    }
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    state.select.removeEventListener('mousedown', onMouseDown);
    state.select.removeEventListener('keydown', onKeyDown);
    state.select.removeEventListener('change', onSelectChange);
    state.select.removeEventListener('blur', onSelectBlur);
    state.select.removeAttribute('data-cerberus-select');
    state.select.removeAttribute('aria-haspopup');
    state.select.removeAttribute('aria-expanded');
    state.select.removeAttribute('aria-controls');
    state.select.removeAttribute('aria-activedescendant');
    if (state.popover) {
      state.popover.remove();
      state.popover = null;
      state.list = null;
    }
    instances.delete(state.select);
  }

  function cleanup(select) {
    const state = instances.get(select);
    if (state && !select.isConnected) {
      destroy(state);
    }
  }

  function onDocumentPointerDown(event) {
    if (!openState) {
      return;
    }
    if (openState.select.contains(event.target) || openState.popover.contains(event.target)) {
      return;
    }
    close(openState);
  }

  function onDocumentKeyDown(event) {
    if (openState && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(openState);
    }
  }

  function onDocumentScroll(event) {
    if (!openState) {
      return;
    }
    if (openState.popover && openState.popover.contains(event.target)) {
      return;
    }
    close(openState, { focus: false });
  }

  function onResize() {
    if (openState) {
      position(openState);
    }
  }

  function attachGlobals() {
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
    window.addEventListener('scroll', onDocumentScroll, true);
    window.addEventListener('resize', onResize);
  }

  function detachGlobals() {
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    window.removeEventListener('scroll', onDocumentScroll, true);
    window.removeEventListener('resize', onResize);
  }

  function enhance(select) {
    if (!(select instanceof HTMLSelectElement) || instances.has(select)) {
      return null;
    }
    if (select.multiple || select.size > 1 || select.dataset.nativeSelect === 'true') {
      return null;
    }
    const state = {
      id: `cerberus-select-${++nextId}`,
      select,
      popover: null,
      list: null,
      open: false,
      active: -1,
      search: '',
      searchTimer: null,
      blurTimer: null,
      observer: null,
      destroyed: false,
    };
    instances.set(select, state);
    select.setAttribute('data-cerberus-select', '');
    select.setAttribute('aria-haspopup', 'listbox');
    select.setAttribute('aria-expanded', 'false');
    select.setAttribute('aria-controls', `${state.id}-listbox`);
    select.addEventListener('mousedown', onMouseDown);
    select.addEventListener('keydown', onKeyDown);
    select.addEventListener('change', onSelectChange);
    select.addEventListener('blur', onSelectBlur);
    const observer = new MutationObserver(() => {
      if (state.open && !select.isConnected) {
        close(state);
        return;
      }
      if (state.open && select.disabled) {
        close(state);
        return;
      }
      if (state.open) {
        renderOptions(state);
        position(state);
      }
    });
    observer.observe(select, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['disabled'],
    });
    state.observer = observer;
    return state;
  }

  function enhanceAll(root) {
    if (!root || !root.querySelectorAll) {
      return;
    }
    if (root.matches && root.matches('select')) {
      enhance(root);
    }
    for (const select of root.querySelectorAll('select')) {
      enhance(select);
    }
  }

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType === 1) {
          enhanceAll(node);
        }
      }
      for (const node of record.removedNodes) {
        if (node.nodeType !== 1) {
          continue;
        }
        if (node.matches && node.matches('select')) {
          cleanup(node);
        }
        if (node.querySelectorAll) {
          for (const select of node.querySelectorAll('select')) {
            cleanup(select);
          }
        }
      }
    }
  });

  function start() {
    enhanceAll(document);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  window.CerberusSelect = {
    enhance,
    closeAll: () => {
      if (openState) {
        close(openState);
      }
    },
    getOpenPopover: () => (openState ? openState.popover : null),
  };
})();
