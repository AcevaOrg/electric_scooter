const { contextBridge, ipcRenderer } = require('electron');

// Backups of the data kept on this computer: status, write today's file (in pieces), open or change the folder.
contextBridge.exposeInMainWorld('posBackup', {
  status: () => ipcRenderer.invoke('backup:status'),
  begin: (day, label) => ipcRenderer.invoke('backup:begin', day, label),
  append: (id, text) => ipcRenderer.invoke('backup:append', id, text),
  finish: (id) => ipcRenderer.invoke('backup:finish', id),
  cancel: (id) => ipcRenderer.invoke('backup:cancel', id),
  openFolder: () => ipcRenderer.invoke('backup:open'),
  chooseFolder: () => ipcRenderer.invoke('backup:choose'),
});
