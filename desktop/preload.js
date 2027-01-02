// SlyWrite 桌面壳预加载脚本：仅暴露安全 Token 读写与外部链接打开接口
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopBridge', {
  secureStore: {
    get: () => ipcRenderer.invoke('sw:secureStore', 'get'),
    set: (token) => ipcRenderer.invoke('sw:secureStore', 'set', String(token ?? '')),
    delete: () => ipcRenderer.invoke('sw:secureStore', 'delete'),
  },
  openExternal: (url) => ipcRenderer.invoke('sw:openExternal', String(url ?? '')),
  version: 'desktop',
});
