const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('yptiDesktop', {
  retryConnection: () => ipcRenderer.send('ypti:retry-connection'),
  getPrinters: () => ipcRenderer.invoke('ypti:get-printers'),
  printDirect: (options) => ipcRenderer.invoke('ypti:print-direct', options),
});
