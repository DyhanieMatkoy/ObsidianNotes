// Dev-only Electron main process.
//
// Loads the running Vite dev server (http://localhost:5173) so you get
// hot-reload of every change to the Vue app without rebuilding or
// re-packaging anything.
//
// Run with:   cd electron && npm run dev
// (the npm script launches `vite` in ../web and this file together)
//
// NOTE: this file is dev-only. Production uses main.js + renderer/.

const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron')
const { registerSftpHandlers } = require('./sftp.js')
const { registerProfileHandlers } = require('./profiles.js')
const { registerDocuments } = require('./documents-ipc.js')
const { registerFsHandlers } = require('./fs-ipc.js')

const VITE_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173'

let projectRoot = null

let mainWindow = null

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 500,
    backgroundColor: '#1e1e2e',
    title: 'Obsidian Notes (dev)',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: false,        // show menu in dev so DevTools etc. are reachable
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,           // matches production; lets file:// and CORS Just Work
      spellcheck: false,
    },
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    return { action: 'allow' }
  })

  mainWindow.loadURL(VITE_URL)
  // Open DevTools by default in dev.
  mainWindow.webContents.openDevTools({ mode: 'detach' })

  // If Vite isn't up yet, retry every 500 ms for ~10 s.
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    if (code === -102) {  // ERR_CONNECTION_REFUSED in Chromium
      setTimeout(() => mainWindow.loadURL(VITE_URL), 500)
    } else {
      console.error('Load failed:', code, desc)
    }
  })
}

app.whenReady().then(() => {
  registerFsHandlers({
    ipcMain, dialog, app,
    getWindow: () => mainWindow,
    getRoot: () => projectRoot,
    setRoot: root => { projectRoot = root },
  })
  registerDocuments({ app, ipcMain, dialog, shell, getWindow: () => mainWindow,
    getRoot: () => projectRoot, setRoot: root => { projectRoot = root } })
  registerProfileHandlers(ipcMain, app)
  registerSftpHandlers(ipcMain)
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
