'use strict';

document.documentElement.dataset.cerberusTestExtension = 'v1';

chrome.runtime.sendMessage({ type: 'cerberus-test-ping' }, (response) => {
  if (response && response.ok) {
    document.documentElement.dataset.cerberusTestVersion = response.version;
  }
});
