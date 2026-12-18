const fs = require('fs/promises')
const path = require('path')
const { randomUUID } = require('crypto')

function registerProfileHandlers(ipcMain, app) {
  const root = path.join(app.getPath('userData'), 'profiles')
  function directory(id) {
    if (typeof id !== 'string' || !/^(default|[a-f0-9-]{36})$/.test(id)) throw new Error('Invalid profile id')
    return path.join(root, id)
  }
  async function atomic(file, text) {
    await fs.writeFile(file + '.tmp', text, { mode: 0o600 })
    await fs.rename(file + '.tmp', file)
  }
  async function create(id, name) {
    const folder = directory(id)
    await fs.mkdir(folder, { recursive: true })
    await atomic(path.join(folder, 'profile.json'), JSON.stringify({ id, name }))
    return { id, name, path: folder }
  }
  ipcMain.handle('profiles:list', async () => {
    await fs.mkdir(root, { recursive: true })
    try { await fs.access(path.join(directory('default'), 'profile.json')) }
    catch { await create('default', 'Основной') }
    const items = []
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      try {
        const folder = directory(entry.name)
        const metadata = JSON.parse(await fs.readFile(path.join(folder, 'profile.json'), 'utf8'))
        items.push({ id: entry.name, name: metadata.name, path: folder })
      } catch { /* Ignore unrelated folders. A corrupt data file is reported by profiles:read. */ }
    }
    return items.sort((a, b) => a.id === 'default' ? -1 : b.id === 'default' ? 1 : a.name.localeCompare(b.name))
  })
  ipcMain.handle('profiles:create', async (_event, name) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('Invalid profile name')
    return create(randomUUID(), name.trim())
  })
  ipcMain.handle('profiles:read', async (_event, id) => {
    try { return JSON.parse(await fs.readFile(path.join(directory(id), 'data.json'), 'utf8')) }
    catch (e) { if (e.code === 'ENOENT') return null; throw e }
  })
  ipcMain.handle('profiles:write', async (_event, id, data) => {
    const folder = directory(id)
    await fs.access(path.join(folder, 'profile.json'))
    await atomic(path.join(folder, 'data.json'), JSON.stringify(data))
  })
}
module.exports = { registerProfileHandlers }
