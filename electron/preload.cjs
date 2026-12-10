const { contextBridge, ipcRenderer } = require('electron');

// Backups of the data kept on this computer: status, write today's file, open or change the folder.
contextBridge.exposeInMainWorld('posBackup', {
  status: () => ipcRenderer.invoke('backup:status'),
  save: (day, text) => ipcRenderer.invoke('backup:save', day, text),
  openFolder: () => ipcRenderer.invoke('backup:open'),
  chooseFolder: () => ipcRenderer.invoke('backup:choose'),
});
