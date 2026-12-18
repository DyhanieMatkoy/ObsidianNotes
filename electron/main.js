// Electron main process — loads the bundled Vue.js dist as a desktop window.
//
// The renderer (Vue app) keeps full DOM/Web Crypto/localStorage support, plus
// a per-app userData folder so notes persist. webSecurity is disabled so the
// renderer's fetch() can talk to Yandex Disk and YouGile without CORS issues
// (the app only loads trusted local files + user-configured cloud endpoints).

const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron')
const fsp = require('fs/promises')
const path = require('path')
const { registerSftpHandlers } = require('./sftp.js')
const { registerProfileHandlers } = require('./profiles.js')
const { registerDocuments } = require('./documents-ipc.js')

// Restrict fs operations to a single user-picked root folder, so the
// renderer cannot read/write arbitrary files outside the project.
let projectRoot = null

function assertInsideRoot(target) {
  if (!projectRoot) throw new Error('No project folder is open')
  const rel = path.relative(projectRoot, target)
  // rel === ''  → target IS the project root (allowed; needed for the
  //               initial readDir of the picked folder).
  // rel.startsWith('..') → escapes the project root.
  // path.isAbsolute(rel) → different drive on Windows (e.g. C: vs D:).
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path outside project root')
  }
}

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

// ---- fs IPC handlers (project mode) --------------------------------------
// Each path the renderer sends is validated to live inside the folder the
// user picked via openFolderPicker — so the renderer can't escape it.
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
    // Structured-clone across IPC: copy into a fresh Uint8Array.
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
    // file:// URL with proper leading slash (Windows: /C:/foo/bar.png).
    const slashed = target.replace(/\\/g, '/').replace(/^([a-zA-Z]:)/, '/$1')
    return 'file://' + encodeURI(slashed).replace(/#/g, '%23').replace(/\?/g, '%3F')
  })

  // Native "Save As" dialog — writes `bytes` to wherever the user picks.
  // Unlike fs:writeFile, this is NOT restricted to projectRoot: the user
  // explicitly chooses the destination through the OS save dialog.
  // Returns the absolute path written, or null if cancelled.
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

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})
