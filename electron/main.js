// Electron main process — loads the bundled Vue.js dist as a desktop window.
//
// The renderer (Vue app) keeps full DOM/Web Crypto/localStorage support, plus
// a per-app userData folder so notes persist. webSecurity is disabled so the
// renderer's fetch() can talk to Yandex Disk and YouGile without CORS issues
// (the app only loads trusted local files + user-configured cloud endpoints).

const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron')
const path = require('path')
const { registerSftpHandlers } = require('./sftp.js')
const { registerProfileHandlers } = require('./profiles.js')
const { registerDocuments } = require('./documents-ipc.js')
const { registerFsHandlers } = require('./fs-ipc.js')

// Restrict fs operations to a single user-picked root folder, so the
// renderer cannot read/write arbitrary files outside the project. The actual
// boundary + symlink checks live in fs-ipc.js (shared with main.dev.js).
let projectRoot = null

// Single-instance lock — clicking the app twice shouldn't launch a second copy.
if (!app.requestSingleInstanceLock()) {
  app.quit()
}

let mainWindow = null

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 500,
    backgroundColor: '#1e1e2e',
    title: 'Obsidian Notes',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Allow fetch() to Yandex Disk / YouGile from a file:// origin.
      webSecurity: false,
      spellcheck: false,
    },
  })

  // Open external links (http/https) in the user's default browser, not in-app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    return { action: 'allow' }
  })

  // Load the Vue production bundle.
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'))

  // Optional DevTools via F12 — useful for debugging on the user's machine.
  // Comment out for production: mainWindow.webContents.openDevTools()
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

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})
