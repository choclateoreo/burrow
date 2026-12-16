const { contextBridge, ipcRenderer } = require('electron')

// Preload runs only in the main frame by default, so preview iframes never see window.burrow.
contextBridge.exposeInMainWorld('burrow', {
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  list: () => ipcRenderer.invoke('list'),
  read: path => ipcRenderer.invoke('read', path),
  readBytes: path => ipcRenderer.invoke('readBytes', path),
  write: (path, text) => ipcRenderer.invoke('write', path, text),
  remove: path => ipcRenderer.invoke('remove', path),
  run: command => ipcRenderer.invoke('run', command),
  stop: () => ipcRenderer.invoke('stop')
})
