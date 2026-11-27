'use strict';

document.documentElement.dataset.cerberusPopup = 'ready';
document.documentElement.dataset.cerberusRuntime = chrome.runtime && chrome.runtime.id
  ? chrome.runtime.id
  : 'none';
