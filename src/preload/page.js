'use strict';

const { ipcRenderer } = require('electron');

function isMainFrame() {
  try {
    return window.top === window;
  } catch {
    return false;
  }
}

if (isMainFrame() && /^https?:$/.test(location.protocol)) {
  let autofillDone = false;
  let lastReported = '';
  let formDirty = false;
  let scrollTimer = null;

  function reportScroll() {
    scrollTimer = null;
    ipcRenderer.send('page:scroll', {
      y: Math.max(0, Math.round(window.scrollY || 0)),
    });
  }

  function scheduleScroll() {
    if (scrollTimer) {
      return;
    }
    scrollTimer = setTimeout(reportScroll, 300);
  }

  function markFormDirty(event) {
    if (formDirty || !event.isTrusted) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const editable =
      target.isContentEditable ||
      target.matches(
        'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select',
      );
    if (!editable) {
      return;
    }
    formDirty = true;
    ipcRenderer.send('page:form-state', true);
  }

  window.addEventListener('scroll', scheduleScroll, { passive: true });
  window.addEventListener('beforeunload', reportScroll);
  document.addEventListener('input', markFormDirty, true);
  document.addEventListener('change', markFormDirty, true);
  document.addEventListener(
    'submit',
    () => {
      if (!formDirty) {
        return;
      }
      formDirty = false;
      ipcRenderer.send('page:form-state', false);
    },
    true,
  );

  function isVisible(input) {
    if (!input || input.disabled || input.readOnly) {
      return false;
    }
    const style = getComputedStyle(input);
    return (
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      input.getClientRects().length > 0
    );
  }

  function isTextInput(input) {
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    return ['text', 'email', 'tel', 'username'].includes(type) && isVisible(input);
  }

  function findUsername(password) {
    const scope = password.form || document;
    const inputs = [...scope.querySelectorAll('input')].filter(isTextInput);
    const before = inputs.filter(
      (input) =>
        input !== password &&
        (password.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_PRECEDING),
    );
    const named = before.find((input) =>
      /username|login|email|user/i.test(
        `${input.autocomplete} ${input.name} ${input.id}`,
      ),
    );
    return named || before[before.length - 1] || inputs[0] || null;
  }

  function setValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    ).set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function firstEmptyPassword() {
    return [...document.querySelectorAll('input[type="password"]')].find(
      (input) => isVisible(input) && !input.value,
    );
  }

  async function autofill() {
    if (autofillDone) {
      return;
    }
    const password = firstEmptyPassword();
    if (!password) {
      return;
    }
    autofillDone = true;
    try {
      const data = await ipcRenderer.invoke('page:autofill', {
        host: location.hostname,
      });
      if (!data || !data.username || !data.password) {
        return;
      }
      const username = findUsername(password);
      if (username && !username.value) {
        setValue(username, data.username);
      }
      if (!password.value) {
        setValue(password, data.password);
      }
    } catch {
      // Автозаполнение не должно мешать загрузке страницы.
    }
  }

  function reportCredentials() {
    const password = [...document.querySelectorAll('input[type="password"]')].find(
      (input) => isVisible(input) && input.value,
    );
    if (!password) {
      return;
    }
    const usernameInput = findUsername(password);
    const username = usernameInput ? usernameInput.value.trim() : '';
    if (!username || !password.value) {
      return;
    }
    const key = `${location.hostname}|${username}|${password.value}`;
    if (key === lastReported) {
      return;
    }
    lastReported = key;
    ipcRenderer.send('page:credentials', {
      host: location.hostname,
      url: location.href,
      username,
      password: password.value,
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    autofill();
    setTimeout(autofill, 900);
    setTimeout(autofill, 2500);
  });
  document.addEventListener('submit', reportCredentials, true);
  window.addEventListener('beforeunload', reportCredentials);
}
