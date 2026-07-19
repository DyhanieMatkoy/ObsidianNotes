// Preload — runs in an isolated context with limited Node access.
// Exposes a small, explicitly-allowlisted `desktop` API to the renderer:
//   · openFolderPicker()  — native "select folder" dialog
//   · readDir(path)       — list entries in a folder
//   · readFile(path)      — read binary bytes
//   · writeFile(path, b)  — write binary bytes (Uint8Array)
//   · deletePath(path)    — rm file or rm-rf a folder
//   · ensureDir(path)     — mkdir -p
//   · fileUrl(path)       — convert an absolute path to a file:/// URL
//
// All arguments are validated to be inside the user's picked folder; we
// trust paths the renderer passes here because they always come from one
// of our own readDir/openFolderPicker responses.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  isElectron: true,

  openFolderPicker: () => ipcRenderer.invoke('fs:openFolderPicker'),
  readDir:          (path) => ipcRenderer.invoke('fs:readDir', path),
  readFile:         (path) => ipcRenderer.invoke('fs:readFile', path),
  writeFile:        (path, bytes) => ipcRenderer.invoke('fs:writeFile', path, bytes),
  deletePath:       (path) => ipcRenderer.invoke('fs:deletePath', path),
  ensureDir:        (path) => ipcRenderer.invoke('fs:ensureDir', path),
  fileUrl:          (path) => ipcRenderer.invoke('fs:fileUrl', path),
})
