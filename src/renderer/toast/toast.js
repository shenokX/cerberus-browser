'use strict';

const toast = document.getElementById('toast');
const message = document.getElementById('message');
let hideTimer = null;

function applyTokens(tokens) {
  if (!tokens || typeof tokens !== 'object') {
    return;
  }
  for (const [key, value] of Object.entries(tokens)) {
    if (typeof value === 'string') {
      document.documentElement.style.setProperty(`--${key}`, value);
    }
  }
}

window.toastBridge.onShow((payload) => {
  const data = payload || {};
  document.documentElement.dataset.theme = data.dark ? 'dark' : 'light';
  applyTokens(data.tokens);
  toast.classList.toggle('is-error', data.type === 'error');
  message.textContent = data.message || '';
  toast.classList.remove('is-visible');
  requestAnimationFrame(() => {
    toast.classList.add('is-visible');
  });
  if (hideTimer) {
    clearTimeout(hideTimer);
  }
  hideTimer = setTimeout(() => {
    toast.classList.remove('is-visible');
  }, 4200);
});
