// Jembatan kecil antara halaman Stage Timer dan aplikasi desktop.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stApp', {
  isApp: true,
  platform: process.platform,
  arch: process.arch,
  /** Buka layar panggung layar penuh di monitor yang dipilih (monitor kedua bila ada). */
  openDisplay: () => ipcRenderer.invoke('st:openDisplay'),
  closeDisplay: () => ipcRenderer.invoke('st:closeDisplay'),
  info: () => ipcRenderer.invoke('st:info'),
});
