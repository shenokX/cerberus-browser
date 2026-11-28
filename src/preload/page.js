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
  let lastReported = '';
  let formDirty = false;
  let scrollTimer = null;
  let offerTimer = null;
  let offerSequence = 0;
  let interactionUntil = 0;
  let lastFocusedField = null;
  let lastOffer = { field: null, at: 0 };
  let offerField = null;
  let offerRequestId = null;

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

  function resolvesOutsideOrigin(value, base) {
    if (!value) {
      return false;
    }
    try {
      return new URL(value, base || location.href).origin !== location.origin;
    } catch {
      return true;
    }
  }

  function formTargetsExternalOrigin(form) {
    if (!form) {
      return false;
    }
    const base = document.baseURI;
    if (resolvesOutsideOrigin(form.getAttribute('action'), base)) {
      return true;
    }
    for (const control of document.querySelectorAll(
      'button[formaction], input[formaction]',
    )) {
      if (control.form !== form) {
        continue;
      }
      if (control.type !== 'submit' && control.type !== 'image') {
        continue;
      }
      const formAction = control.getAttribute('formaction');
      if (formAction && resolvesOutsideOrigin(formAction, base)) {
        return true;
      }
    }
    return false;
  }

  function isEligiblePassword(input) {
    if (
      !input ||
      !input.isConnected ||
      input.type !== 'password' ||
      input.disabled ||
      input.readOnly ||
      input.value ||
      !isVisible(input)
    ) {
      return false;
    }
    const form = input.form;
    const autocomplete = `${input.autocomplete || ''} ${
      form ? form.getAttribute('autocomplete') || '' : ''
    }`;
    return (
      !/\bnew-password\b/i.test(autocomplete) && !formTargetsExternalOrigin(form)
    );
  }

  function passwordTarget(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const target = path.length > 0 ? path[0] : event.target;
    return target instanceof HTMLInputElement && target.type === 'password'
      ? target
      : null;
  }

  function anchorFor(input) {
    const rect = input.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      bottom: Math.round(rect.bottom),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  function usernameValue(password) {
    const input = findUsername(password);
    return input ? input.value.trim() : '';
  }

  function createRequestId() {
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
      }
    } catch {
      // В небезопасном контексте используем getRandomValues.
    }
    const bytes = new Uint8Array(16);
    try {
      globalThis.crypto.getRandomValues(bytes);
    } catch {
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
      }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0'));
    return [
      hex.slice(0, 4).join(''),
      hex.slice(4, 6).join(''),
      hex.slice(6, 8).join(''),
      hex.slice(8, 10).join(''),
      hex.slice(10, 16).join(''),
    ].join('-');
  }

  function requestOffer(field) {
    if (!isEligiblePassword(field)) {
      return;
    }
    const now = Date.now();
    if (lastOffer.field === field && now - lastOffer.at < 700) {
      return;
    }
    lastOffer = { field, at: now };
    lastFocusedField = field;
    const requestId = createRequestId();
    const sequence = ++offerSequence;
    offerField = field;
    offerRequestId = requestId;
    ipcRenderer
      .invoke('page:autofill-request', {
        requestId,
        username: usernameValue(field),
        anchor: anchorFor(field),
      })
      .then((result) => {
        if (sequence !== offerSequence) {
          return;
        }
        if (result && result.shown && typeof result.requestId === 'string') {
          offerRequestId = result.requestId;
          return;
        }
        if (offerRequestId === requestId) {
          offerField = null;
          offerRequestId = null;
        }
      })
      .catch(() => {
        if (sequence === offerSequence && offerRequestId === requestId) {
          offerField = null;
          offerRequestId = null;
        }
      });
  }

  function scheduleOffer(field) {
    lastFocusedField = field;
    if (offerTimer) {
      clearTimeout(offerTimer);
    }
    offerTimer = setTimeout(() => {
      offerTimer = null;
      requestOffer(field);
    }, 0);
  }

  function handlePointer(event) {
    if (!event.isTrusted) {
      return;
    }
    const field = passwordTarget(event);
    if (!field) {
      return;
    }
    interactionUntil = Date.now() + 1200;
    scheduleOffer(field);
  }

  document.addEventListener('pointerdown', handlePointer, true);
  document.addEventListener('click', handlePointer, true);
  document.addEventListener(
    'focusin',
    (event) => {
      if (!event.isTrusted) {
        return;
      }
      const field = passwordTarget(event);
      if (!field || Date.now() > interactionUntil) {
        return;
      }
      scheduleOffer(field);
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.isTrusted && event.key === 'Tab') {
        interactionUntil = Date.now() + 1200;
      }
    },
    true,
  );

  ipcRenderer.on('page:autofill-fill', (_event, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    if (!offerField || !offerRequestId || data.requestId !== offerRequestId) {
      return;
    }
    const field = offerField;
    offerField = null;
    offerRequestId = null;
    if (!isEligiblePassword(field)) {
      return;
    }
    const usernameInput = findUsername(field);
    const username = String(data.username || '');
    const password = String(data.password || '');
    if (!username || !password) {
      return;
    }
    if (
      usernameInput &&
      usernameInput.value.trim() &&
      usernameInput.value.trim() !== username
    ) {
      lastFocusedField = usernameInput;
      usernameInput.focus({ preventScroll: true });
      return;
    }
    if (usernameInput && !usernameInput.value.trim()) {
      setValue(usernameInput, username);
    }
    if (isEligiblePassword(field)) {
      setValue(field, password);
      lastFocusedField = field;
    }
  });

  ipcRenderer.on('page:autofill-focus', () => {
    const field = lastFocusedField;
    if (!field || !field.isConnected || !isVisible(field)) {
      return;
    }
    try {
      field.focus({ preventScroll: true });
    } catch {
      field.focus();
    }
  });

  ipcRenderer.on('page:autofill-probe', (_event, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    const requestId = String(data.requestId || '');
    if (!requestId) {
      return;
    }
    const eligible = [...document.querySelectorAll('input[type="password"]')].filter(
      isEligiblePassword,
    );
    const active = document.activeElement;
    const field =
      (active instanceof HTMLInputElement && eligible.includes(active) ? active : null) ||
      (lastFocusedField && eligible.includes(lastFocusedField)
        ? lastFocusedField
        : null) ||
      eligible[eligible.length - 1] ||
      null;
    if (!field) {
      ipcRenderer.send('page:autofill-probe-result', {
        requestId,
        available: false,
      });
      return;
    }
    offerSequence += 1;
    offerField = field;
    offerRequestId = requestId;
    lastFocusedField = field;
    ipcRenderer.send('page:autofill-probe-result', {
      requestId,
      available: true,
      username: usernameValue(field),
      anchor: anchorFor(field),
    });
  });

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

  document.addEventListener('submit', reportCredentials, true);
  window.addEventListener('beforeunload', reportCredentials);
}
