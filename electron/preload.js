// Preload — runs in an isolated context with limited Node access.
// Exposes a small, explicitly-allowlisted `desktop` API to the renderer:
//   · openFolderPicker()  — native "select folder" dialog
//   · readDir(path)       — list entries in a folder
//   · readFile(path)      — read binary bytes
//   · writeFile(path, b)  — write binary bytes (Uint8Array)
//   · deletePath(path, opts) — rm a file or (opts.recursive) folder
//   · ensureDir(path)     — mkdir -p
//   · createDirectory(path)— mkdir one folder (fails if exists)
//   · movePath(from, to)  — rename/move without overwriting
//   · copyPath(from, to)  — recursive copy without overwriting
//   · fileUrl(path)       — convert an absolute path to a file:/// URL
//   · saveAsDialog(name, b) — native "save as" dialog, writes anywhere
//   · sftpAvailable()     — is the in-box OpenSSH sftp client present
//   · sftpRead(cfg)       — read the remote sync file (bytes or null)
//   · sftpWrite(cfg, b)   — write the remote sync file
//
// SFTP cfg: { host, port, username, keyPath, remotePath } — key-based auth
// only (the ssh sync transport talks to the self-hosted sync service).
//
// All arguments are validated to be inside the user's picked folder; we
// trust paths the renderer passes here because they always come from one
// of our own readDir/openFolderPicker responses.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  takeDocumentLaunch: () => ipcRenderer.invoke('documents:takeLaunch'),
  openDocumentLaunch: file => ipcRenderer.invoke('documents:openLaunch', file),
  onDocumentLaunch: callback => {
    const listener = () => callback()
    ipcRenderer.on('documents:launch', listener)
    return () => ipcRenderer.removeListener('documents:launch', listener)
  },
  exportDocx: request => ipcRenderer.invoke('documents:export', request),
  docxTemplate: action => ipcRenderer.invoke('documents:template', action),
  revealDocx: () => ipcRenderer.invoke('documents:reveal'),
  explorerCommands: remove => ipcRenderer.invoke('documents:explorer', remove),
  platform: process.platform,
  isElectron: true,
  profilesList: () => ipcRenderer.invoke('profiles:list'),
  profilesCreate: (name) => ipcRenderer.invoke('profiles:create', name),
  profilesRead: (id) => ipcRenderer.invoke('profiles:read', id),
  profilesWrite: (id, data) => ipcRenderer.invoke('profiles:write', id, data),

  openFolderPicker: () => ipcRenderer.invoke('fs:openFolderPicker'),
  readDir:          (path) => ipcRenderer.invoke('fs:readDir', path),
  readFile:         (path) => ipcRenderer.invoke('fs:readFile', path),
  writeFile:        (path, bytes) => ipcRenderer.invoke('fs:writeFile', path, bytes),
  deletePath:       (path, opts) => ipcRenderer.invoke('fs:deletePath', path, opts),
  ensureDir:        (path) => ipcRenderer.invoke('fs:ensureDir', path),
  createDirectory:  (path) => ipcRenderer.invoke('fs:createDirectory', path),
  movePath:         (from, to) => ipcRenderer.invoke('fs:movePath', from, to),
  copyPath:         (from, to) => ipcRenderer.invoke('fs:copyPath', from, to),
  fileUrl:          (path) => ipcRenderer.invoke('fs:fileUrl', path),
  saveAsDialog:     (defaultName, bytes) => ipcRenderer.invoke('fs:saveAsDialog', defaultName, bytes),
  sftpAvailable:    () => ipcRenderer.invoke('sftp:available'),
  sftpRead:         (cfg) => ipcRenderer.invoke('sftp:read', cfg),
  sftpWrite:        (cfg, bytes) => ipcRenderer.invoke('sftp:write', cfg, bytes),
})
