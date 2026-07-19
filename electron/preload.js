// Preload — runs in an isolated context with limited Node access.
// Currently a no-op (the renderer is self-contained), but kept so we can
// later expose desktop-only APIs (file dialogs, native notifications, etc.)
// without re-architecting the renderer.
const { contextBridge } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  isElectron: true,
})
