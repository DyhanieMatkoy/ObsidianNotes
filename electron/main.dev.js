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
const fsp = require('fs/promises')
const path = require('path')
const { registerSftpHandlers } = require('./sftp.js')
const { registerProfileHandlers } = require('./profiles.js')
const { registerDocuments } = require('./documents-ipc.js')

const VITE_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173'

let projectRoot = null

function assertInsideRoot(target) {
  if (!projectRoot) throw new Error('No project folder is open')
  const rel = path.relative(projectRoot, target)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path outside project root')
  }
}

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
  registerFsHandlers()
  registerDocuments({ app, ipcMain, dialog, shell, getWindow: () => mainWindow,
    getRoot: () => projectRoot, setRoot: root => { projectRoot = root } })
  registerProfileHandlers(ipcMain, app)
  registerSftpHandlers(ipcMain)
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

function registerFsHandlers() {
  ipcMain.handle('fs:openFolderPicker', async () => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    const result = await dialog.showOpenDialog(win, {
      title: 'Open project folder',
      properties: ['openDirectory'],
    })
    if (result.canceled || !result.filePaths.length) return null
    projectRoot = path.resolve(result.filePaths[0])
    return projectRoot
  })

  ipcMain.handle('fs:readDir', async (_e, raw) => {
    const dir = path.resolve(projectRoot || raw, raw)
    assertInsideRoot(dir)
    const out = []
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      let mtime = 0
      try { mtime = (await fsp.stat(full)).mtimeMs } catch {}
      out.push({ name: entry.name, isDir: entry.isDirectory(), path: full, mtime })
    }
    return out
  })

  ipcMain.handle('fs:readFile', async (_e, raw) => {
    const target = path.resolve(projectRoot || raw, raw)
    assertInsideRoot(target)
    const buf = await fsp.readFile(target)
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  })

  ipcMain.handle('fs:writeFile', async (_e, raw, bytes) => {
    const target = path.resolve(projectRoot || raw, raw)
    assertInsideRoot(target)
    await fsp.writeFile(target, Buffer.from(bytes))
  })

  ipcMain.handle('fs:deletePath', async (_e, raw) => {
    const target = path.resolve(projectRoot || raw, raw)
    assertInsideRoot(target)
    await fsp.rm(target, { recursive: true, force: true })
  })

  ipcMain.handle('fs:ensureDir', async (_e, raw) => {
    const target = path.resolve(projectRoot || raw, raw)
    assertInsideRoot(target)
    await fsp.mkdir(target, { recursive: true })
  })

  ipcMain.handle('fs:fileUrl', async (_e, raw) => {
    const target = path.resolve(projectRoot || raw, raw)
    assertInsideRoot(target)
    const slashed = target.replace(/\\/g, '/').replace(/^([a-zA-Z]:)/, '/$1')
    return 'file://' + encodeURI(slashed).replace(/#/g, '%23').replace(/\?/g, '%3F')
  })

  // Native "Save As" dialog — writes `bytes` to wherever the user picks.
  // Not restricted to projectRoot: the user explicitly chooses destination.
  ipcMain.handle('fs:saveAsDialog', async (_e, defaultName, bytes) => {
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    const result = await dialog.showSaveDialog(win, {
      title: 'Save note as',
      defaultPath: defaultName || 'note.md',
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    })
    if (result.canceled || !result.filePath) return null
    await fsp.writeFile(result.filePath, Buffer.from(bytes))
    return result.filePath
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
