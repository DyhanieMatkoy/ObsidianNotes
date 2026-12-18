const path = require('path')
const fs = require('fs/promises')
const { convertDocx } = require('./docx')
const { parseLaunch, setExplorerCommands } = require('./explorer')

function registerDocuments({ app, ipcMain, dialog, shell, getWindow, getRoot, setRoot }) {
  const pending = []
  const authorizedLaunches = new Set()
  let lastExport = null
  const owner = () => getWindow()
  function enqueue(argv) {
    const request = parseLaunch(argv)
    if (request) {
      pending.push(request)
      owner()?.webContents.send('documents:launch')
    }
  }
  enqueue(process.argv)
  app.on('second-instance', (_event, argv) => enqueue(argv))
  ipcMain.handle('documents:openLaunch', async (_e, file) => {
    // The path is accepted only if it originated from this process's launch queue.
    if (!authorizedLaunches.delete(file)) throw new Error('Недопустимый путь запуска.')
    const full = path.resolve(file)
    if (!(await fs.stat(full)).isFile()) throw new Error('Файл не найден.')
    setRoot(path.dirname(full))
    return { root: path.dirname(full), name: path.basename(full) }
  })
  ipcMain.handle('documents:takeLaunch', () => {
    const request = pending.shift() || null
    if (request) authorizedLaunches.add(request.file)
    return request
  })
  ipcMain.handle('documents:export', async (_e, request) => {
    const root = getRoot()
    let resourceDir
    if (request.relativePath && root) {
      const full = path.resolve(root, request.relativePath)
      const rel = path.relative(root, full)
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Файл вне проекта.')
      resourceDir = path.dirname(full)
    }
    const settingsPath = path.join(app.getPath('userData'), 'docx-settings.json')
    let settings = {}
    try { settings = JSON.parse(await fs.readFile(settingsPath, 'utf8')) } catch {}
    const safeName = String(request.name || 'Документ').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'Документ'
    const result = await dialog.showSaveDialog(owner(), {
      title: 'Экспорт в DOCX', defaultPath: path.join(resourceDir || app.getPath('documents'), `${safeName}.docx`),
      filters: [{ name: 'Документ Word', extensions: ['docx'] }],
    })
    if (result.canceled) return null
    const exported = await convertDocx({ content: request.content, output: result.filePath, resourceDir, reference: settings.reference })
    lastExport = exported.path
    return exported
  })
  ipcMain.handle('documents:template', async (_e, action) => {
    const settingsPath = path.join(app.getPath('userData'), 'docx-settings.json')
    if (action === 'default') {
      await fs.writeFile(settingsPath, '{}')
      return 'Стандартный шаблон'
    }
    if (action === 'copy') {
      const result = await dialog.showSaveDialog(owner(), { defaultPath: 'reference.docx', filters: [{ name: 'Шаблон Word', extensions: ['docx'] }] })
      if (result.canceled) return null
      await fs.copyFile(path.join(__dirname.replace(/app\.asar([\\/]|$)/, 'app.asar.unpacked$1'), 'templates', 'reference.docx'), result.filePath)
      shell.showItemInFolder(result.filePath)
      return result.filePath
    }
    if (action !== 'choose') throw new Error('Неизвестная команда шаблона.')
    const result = await dialog.showOpenDialog(owner(), { properties: ['openFile'], filters: [{ name: 'Шаблон Word', extensions: ['docx'] }] })
    if (result.canceled) return null
    await fs.writeFile(settingsPath, JSON.stringify({ reference: result.filePaths[0] }))
    return result.filePaths[0]
  })
  ipcMain.handle('documents:reveal', () => { if (lastExport) shell.showItemInFolder(lastExport) })
  ipcMain.handle('documents:explorer', (_e, remove) => setExplorerCommands(process.execPath, process.defaultApp ? app.getAppPath() : null, remove === true))
}
module.exports = { registerDocuments }
