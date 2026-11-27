'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('toastBridge', {
  onShow: (callback) => {
    ipcRenderer.on('toast:show', (_event, payload) => callback(payload));
  },
});
