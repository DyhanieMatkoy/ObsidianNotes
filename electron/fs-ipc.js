// Project-folder filesystem IPC handlers shared by main.js and main.dev.js.
//
// Security model:
//   · every renderer-supplied path must resolve inside the user-picked
//     project root (lexically AND after resolving symlinks/realpath);
//   · missing paths are checked through their nearest existing ancestor so a
//     symlinked directory cannot be used to create files outside the root;
//   · moves/copies never overwrite an existing destination;
//   · deleting a non-empty directory requires explicit `{ recursive: true }`.
const fsp = require('fs/promises')
const path = require('path')

function isInside(rootReal, candidate) {
  const rel = path.relative(rootReal, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function registerFsHandlers({ ipcMain, dialog, app, getWindow, getRoot, setRoot }) {
  const rootValue = () => (getRoot ? getRoot() : null)

  async function resolveInsideRoot(raw, { rootOverride = null, allowRoot = false } = {}) {
    const root = rootOverride || rootValue()
    if (!root) throw new Error('No project folder is open')
    if (typeof raw !== 'string' || (!raw && !allowRoot)) throw new Error('Недопустимый путь: пустая строка.')
    if (raw.includes('\0')) throw new Error('Недопустимый путь: управляющие символы.')
    const rootAbs = path.resolve(root)
    const rootReal = await fsp.realpath(rootAbs).catch(() => rootAbs)
    const target = path.resolve(rootAbs, raw)
    if (!isInside(rootAbs, target)) throw new Error('Path outside project root')
    // Resolve the nearest existing ancestor (or the target itself) to catch
    // symlinks/junctions that point outside the project.
    let cursor = target
    const missing = []
    for (;;) {
      try {
        await fsp.lstat(cursor)
        break
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
        if (path.resolve(cursor) === rootAbs) {
          throw new Error('Path outside project root')
        }
        missing.unshift(path.basename(cursor))
        const parent = path.dirname(cursor)
        if (parent === cursor) throw new Error('Path outside project root')
        cursor = parent
      }
    }
    const realBase = await fsp.realpath(cursor)
    const resolved = path.resolve(realBase, ...missing)
    if (!isInside(rootReal, resolved)) {
      throw new Error('Path outside project root (symlink escape blocked)')
    }
    return { target, resolved, rootAbs, rootReal }
  }

  async function pathExists(p) {
    try { await fsp.lstat(p); return true } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }

  async function movePath(rawFrom, rawTo) {
    const from = await resolveInsideRoot(rawFrom)
    const to = await resolveInsideRoot(rawTo)
    const fromStat = await fsp.lstat(from.target)
    // Same path (or case-only rename on a case-insensitive FS) is allowed.
    const sameEntry = from.target.toLowerCase() === to.target.toLowerCase()
    if (!sameEntry) {
      if (from.resolved === to.resolved) throw new Error('Источник и назначение совпадают.')
      if (fromStat.isDirectory()) {
        const rel = path.relative(from.resolved, to.resolved)
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          throw new Error('Нельзя переместить папку внутрь самой себя.')
        }
      }
      if (await pathExists(to.target)) {
        throw new Error('Объект уже существует; перезапись запрещена: ' + rawTo)
      }
      const destParent = path.dirname(to.target)
      const parentStat = await fsp.stat(destParent).catch(() => null)
      if (!parentStat || !parentStat.isDirectory()) throw new Error('Папка назначения не найдена: ' + rawTo)
    }
    try {
      await fsp.rename(from.target, to.target)
    } catch (error) {
      if (error?.code !== 'EXDEV') throw error
      // Cross-device move: copy (no overwrite, partial copy removed on error)
      // and only then remove the source. Not atomic.
      await copyPath(rawFrom, rawTo)
      await fsp.rm(from.target, { recursive: true, force: false })
    }
  }

  async function copyTree(source, destination) {
    const stat = await fsp.lstat(source)
    if (stat.isSymbolicLink()) {
      throw new Error('Символические ссылки не копируются: ' + path.basename(source))
    }
    if (stat.isDirectory()) {
      await fsp.mkdir(destination)
      for (const name of await fsp.readdir(source)) {
        await copyTree(path.join(source, name), path.join(destination, name))
      }
      return
    }
    if (!stat.isFile()) throw new Error('Неподдерживаемый тип объекта: ' + path.basename(source))
    await fsp.copyFile(source, destination, 1 /* COPYFILE_EXCL */)
  }

  async function copyPath(rawFrom, rawTo) {
    const from = await resolveInsideRoot(rawFrom)
    const to = await resolveInsideRoot(rawTo)
    await fsp.lstat(from.target) // throws ENOENT if missing
    if (from.target.toLowerCase() === to.target.toLowerCase()) {
      throw new Error('Источник и назначение совпадают.')
    }
    if (from.resolved === to.resolved) throw new Error('Источник и назначение совпадают.')
    const fromStat = await fsp.lstat(from.target)
    if (fromStat.isDirectory()) {
      const rel = path.relative(from.resolved, to.resolved)
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        throw new Error('Нельзя скопировать папку внутрь самой себя.')
      }
    }
    if (await pathExists(to.target)) {
      throw new Error('Объект уже существует; перезапись запрещена: ' + rawTo)
    }
    const destParent = path.dirname(to.target)
    const parentStat = await fsp.stat(destParent).catch(() => null)
    if (!parentStat || !parentStat.isDirectory()) throw new Error('Папка назначения не найдена: ' + rawTo)
    try {
      await copyTree(from.target, to.target)
    } catch (error) {
      // Best-effort cleanup of the partial copy; report cleanup problems too.
      try {
        if (await pathExists(to.target)) await fsp.rm(to.target, { recursive: true, force: true })
      } catch (cleanupError) {
        const wrapped = new Error(`${error.message}. Не удалось удалить частичную копию: ${cleanupError.message}`)
        wrapped.cause = error
        throw wrapped
      }
      throw error
    }
  }

  async function deletePath(raw, options = {}) {
    const recursive = options === true || options?.recursive === true
    const target = await resolveInsideRoot(raw)
    if (target.target.toLowerCase() === target.rootAbs.toLowerCase() || target.resolved.toLowerCase() === target.rootReal.toLowerCase()) {
      throw new Error('Нельзя удалить корневую папку проекта.')
    }
    const stat = await fsp.lstat(target.target)
    if (stat.isDirectory()) {
      if (!recursive) {
        const children = await fsp.readdir(target.target)
        if (children.length) throw new Error('Папка не пуста. Удаление требует подтверждения (recursive: true).')
        await fsp.rmdir(target.target)
      } else {
        await fsp.rm(target.target, { recursive: true, force: false })
      }
    } else {
      await fsp.unlink(target.target)
    }
  }

  ipcMain.handle('fs:openFolderPicker', async () => {
    const win = (getWindow && getWindow()) || null
    const result = await dialog.showOpenDialog(win, {
      title: 'Open project folder',
      properties: ['openDirectory'],
    })
    if (result.canceled || !result.filePaths.length) return null
    const picked = path.resolve(result.filePaths[0])
    const real = await fsp.realpath(picked).catch(() => picked)
    if (setRoot) setRoot(real)
    return real
  })

  ipcMain.handle('fs:readDir', async (_e, raw) => {
    const { target, rootReal } = await resolveInsideRoot(raw, { allowRoot: true })
    const out = []
    for (const entry of await fsp.readdir(target, { withFileTypes: true })) {
      const full = path.join(target, entry.name)
      let isDir = entry.isDirectory()
      let mtime = 0
      try {
        if (entry.isSymbolicLink()) {
          // Do not expose entries whose symlink target escapes the project.
          const real = await fsp.realpath(full)
          if (!isInside(rootReal, real)) continue
          const stat = await fsp.stat(full)
          isDir = stat.isDirectory()
          mtime = stat.mtimeMs
        } else {
          mtime = (await fsp.stat(full)).mtimeMs
        }
      } catch { /* unreadable/broken entry metadata is optional */ }
      out.push({ name: entry.name, isDir, path: full, mtime })
    }
    return out
  })

  ipcMain.handle('fs:readFile', async (_e, raw) => {
    const input = await resolveInsideRoot(raw)
    const buf = await fsp.readFile(input.target)
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  })

  ipcMain.handle('fs:writeFile', async (_e, raw, bytes) => {
    const input = await resolveInsideRoot(raw)
    await fsp.writeFile(input.target, Buffer.from(bytes))
  })

  ipcMain.handle('fs:deletePath', async (_e, raw, options) => {
    await deletePath(raw, options)
  })

  ipcMain.handle('fs:ensureDir', async (_e, raw) => {
    const input = await resolveInsideRoot(raw)
    const stat = await fsp.stat(input.target).catch(() => null)
    if (stat && !stat.isDirectory()) throw new Error('Путь занят файлом: ' + raw)
    await fsp.mkdir(input.target, { recursive: true })
  })

  ipcMain.handle('fs:createDirectory', async (_e, raw) => {
    const input = await resolveInsideRoot(raw)
    if (await pathExists(input.target)) throw new Error('Объект уже существует: ' + raw)
    const parent = await fsp.stat(path.dirname(input.target)).catch(() => null)
    if (!parent || !parent.isDirectory()) throw new Error('Родительская папка не найдена: ' + raw)
    await fsp.mkdir(input.target)
  })

  ipcMain.handle('fs:movePath', async (_e, rawFrom, rawTo) => {
    await movePath(rawFrom, rawTo)
  })

  ipcMain.handle('fs:copyPath', async (_e, rawFrom, rawTo) => {
    await copyPath(rawFrom, rawTo)
  })

  ipcMain.handle('fs:fileUrl', async (_e, raw) => {
    const input = await resolveInsideRoot(raw)
    const slashed = input.target.replace(/\\/g, '/').replace(/^([a-zA-Z]:)/, '/$1')
    return 'file://' + encodeURI(slashed).replace(/#/g, '%23').replace(/\?/g, '%3F')
  })

  // Native "Save As" dialog — writes `bytes` to wherever the user picks.
  // Unlike fs:writeFile this is NOT restricted to projectRoot: the user
  // explicitly chooses the destination through the OS save dialog.
  ipcMain.handle('fs:saveAsDialog', async (_e, defaultName, bytes) => {
    const win = (getWindow && getWindow()) || null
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

  return { resolveInsideRoot, movePath, copyPath, deletePath }
}

module.exports = { registerFsHandlers, isInside }
