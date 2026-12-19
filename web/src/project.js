import { profileStorage } from './profiles.js'
/**
 * Project mode — open/save a folder (local filesystem or Yandex Disk) as a
 * set of files. Three interchangeable backends implement the same adapter
 * contract so App.vue / SyncDialog / FileManager can treat all sources uniformly.
 *
 *   local (Electron) — real folder on disk via preload IPC
 *   local (Browser)  — File System Access API
 *   yandex           — folder on Yandex Disk via REST API
 *
 * Unified adapter contract (all additions are backwards compatible with the
 * legacy listMarkdownFiles/readFile/writeFile/deleteFile/ensureDir helpers):
 *   kind
 *   capabilities: {
 *     list, read, write, createDirectory, move, copy, remove, rename,
 *     moveAtomic, copyAtomic, transactional, caseSensitive, notes, limitations
 *   }
 *   listEntries()            -> Promise<{ path, name, kind, id?, modified? }[]>
 *                               kind: 'directory' | 'note' | 'file' (includes
 *                               directories even when empty, and non-note files)
 *   read(path) / readBinary(path)
 *   write(path, data) / writeFile(path,text) / writeBinary(path,bytes)
 *   createDirectory(path)
 *   move(from, to)           -> never overwrites, rejects root/descendant moves
 *   copy(from, to)           -> never overwrites
 *   remove(path, {recursive})-> non-empty directories require recursive:true
 *   resolveImageUrl(src, notePath)
 *   getPermissionState()/requestPermission() (FSA; others report granted)
 *
 * Paths passed to adapters are relative to the project root (`''` = root),
 * always use `/` and are validated by tree.js. Adapter guarantees differ:
 * pre-move planning/validation is not a transaction; see `capabilities` and
 * docs/WIKI.md.
 */

import { reactive } from 'vue'
import * as yandex from './yandex.js'
import {
  TreeError, assertValidPath, assertValidName, isMarkdownName, noteNameOf,
  isDescendant, isExcludedFromNoteTree, defaultCapabilities, requireCapability,
} from './tree.js'

const ATTACHMENTS_DIR = 'attachments'
const IMG_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']

/** Reactive project state — consumed by App.vue. */
export const project = reactive({
  mode: 'vault',        // 'vault' | 'local' | 'yandex'
  rootName: '',         // display name (folder basename or Yandex path)
  rootPath: '',         // absolute root path (local) or Yandex path
  yandexToken: '',      // for yandex mode
  note: null,           // currently active note's relPath (for image resolution)
})

let _adapter = null      // active adapter (null in vault mode)
const _blobCache = new Map()  // src -> objectURL (for image rendering)

// ---- helpers -------------------------------------------------------------

const isElectron = () => typeof window !== 'undefined' && window.desktop?.isElectron
const hasFSA = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function'

function normSlash(p) { return (p || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '') }

function joinPath(a, b) {
  const left = normSlash(a), right = normSlash(b)
  if (!right) return left
  if (!left) return right
  return left + '/' + right
}

function dirname(p) {
  const n = normSlash(p)
  const i = n.lastIndexOf('/')
  return i < 0 ? '' : n.slice(0, i)
}

function basename(p) {
  const n = normSlash(p)
  const i = n.lastIndexOf('/')
  return i < 0 ? n : n.slice(i + 1)
}

function stripExt(name) {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(0, i) : name
}

function extOf(name) {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

function isImageName(name) {
  return IMG_EXTS.includes(extOf(name))
}

/** Derive a display name + folder from a relative path. */
function fileMeta(relPath) {
  const n = relPath
  const name = stripExt(basename(n))
  const folder = dirname(n)
  return { name, folder, path: n }
}

function validateRel(rel, { allowRoot = false, platform = null, names = false } = {}) {
  assertValidPath(rel, { allowRoot })
  if (names && rel) {
    for (const segment of rel.split('/')) {
      assertValidName(segment, { platform: platform || 'generic' })
    }
  }
  return rel
}

function wrapError(error, prefix) {
  if (error instanceof TreeError) return error
  const message = String(error?.message || error || 'Неизвестная ошибка')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
  let code = error?.code || error?.name || 'OPERATION_FAILED'
  if (!['ENOENT', 'NotFoundError', 'EEXIST', 'ALREADY_EXISTS', 'EACCES', 'EPERM', 'EBUSY', 'ENOTEMPTY'].includes(code)) {
    // Electron IPC strips custom error properties, so classify by message.
    if (/уже существует|перезапись запрещена/i.test(message)) code = 'ALREADY_EXISTS'
    else if (/не пуста/i.test(message)) code = 'NOT_EMPTY'
    else if (/нет прав|доступ запрещ|permission denied|отозвано/i.test(message)) code = 'PERMISSION_DENIED'
    else if (/занят/i.test(message)) code = 'BUSY'
  }
  if (code === 'ENOENT' || code === 'NotFoundError') {
    return new TreeError(`${prefix}: объект не найден.`, 'NOT_FOUND', { cause: error })
  }
  if (code === 'EEXIST' || code === 'ALREADY_EXISTS' || code === 'DiskPathExistsError' || code === 'DiskResourceAlreadyExistsError') {
    return new TreeError(`${prefix}: объект уже существует (перезапись запрещена).`, 'ALREADY_EXISTS', { cause: error })
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'NotAllowedError' || code === 'PERMISSION_DENIED') {
    return new TreeError(`${prefix}: нет прав доступа или разрешение отозвано.`, 'PERMISSION_DENIED', { cause: error })
  }
  if (code === 'EBUSY' || code === 'ETXTBSY' || code === 'BUSY') {
    return new TreeError(`${prefix}: файл или папка заняты другим процессом. Повторите после закрытия файла.`, 'BUSY', { cause: error })
  }
  if (code === 'ENOTEMPTY' || code === 'NOT_EMPTY') {
    return new TreeError(`${prefix}: папка не пуста.`, 'NOT_EMPTY', { cause: error })
  }
  if (code === 'TreeError') {
    return new TreeError(`${prefix}: ${message}`, error.code || 'OPERATION_FAILED', { cause: error })
  }
  return new TreeError(`${prefix}: ${message}`, code, { cause: error })
}

function markdownFromEntries(entries) {
  return entries
    .filter(e => e.kind === 'note' && !isExcludedFromNoteTree(e.path))
    .map(e => ({ ...fileMeta(e.path), name: noteNameOf(e.name), modified: e.modified || 0 }))
    .sort((a, b) => (b.modified || 0) - (a.modified || 0))
}

// =========================================================================
// Adapter: Electron (native fs via preload IPC)
// =========================================================================
function electronAdapter(rootPath) {
  const d = window.desktop
  const platform = d.platform || 'win32'
  const fullOf = rel => joinPath(rootPath, rel)
  const capabilities = defaultCapabilities({
    caseSensitive: !['win32', 'darwin'].includes(platform),
    moveAtomic: true,
    copyAtomic: false,
    transactional: false,
    notes: {
      move: 'Переименование/перенос в пределах одного диска атомарен на уровне файловой системы; серия операций и правка ссылок не атомарны.',
      copy: 'Копирование папок выполняется пофайлово и не атомарно; при ошибке частичная копия удаляется.',
      remove: 'Удаление непустой папки требует подтверждения (recursive: true).',
    },
    limitations: [
      { key: 'copy', text: 'Копирование папки не атомарно.' },
      { key: 'transactional', text: 'План перемещения с обновлением ссылок не является транзакцией; при сбое выполняется откат.' },
    ],
  })

  async function verifyPresent(fullPath, expected) {
    const parent = dirname(fullPath)
    const name = basename(fullPath)
    const entries = await d.readDir(parent)
    const exists = entries.some(e => e.name === name)
    if (expected && !exists) throw new TreeError(`Проверка не удалась: объект «${name}» отсутствует после операции.`, 'VERIFICATION_FAILED', { path: fullPath })
    if (!expected && exists) throw new TreeError(`Проверка не удалась: объект «${name}» всё ещё существует.`, 'VERIFICATION_FAILED', { path: fullPath })
  }

  const adapter = {
    kind: 'local',
    capabilities,
    async listEntries() {
      const out = []
      async function walk(relDir) {
        const dirFull = relDir ? fullOf(relDir) : fullOf('')
        const entries = await d.readDir(dirFull)
        for (const e of entries) {
          const childRel = relDir ? relDir + '/' + e.name : e.name
          const base = { path: childRel, name: e.name }
          if (e.mtime) base.modified = e.mtime
          if (e.isDir) {
            out.push({ ...base, kind: 'directory' })
            await walk(childRel)
          } else {
            out.push({ ...base, kind: isMarkdownName(e.name) ? 'note' : 'file' })
          }
        }
      }
      await walk('')
      return out.sort((a, b) => a.path.localeCompare(b.path))
    },
    async listMarkdownFiles() {
      return markdownFromEntries(await adapter.listEntries())
    },
    async read(rel) { return adapter.readFile(rel) },
    async readFile(rel) {
      validateRel(rel)
      try { return new TextDecoder().decode(await d.readFile(fullOf(rel))) }
      catch (e) { throw wrapError(e, `Не удалось прочитать «${rel}»`) }
    },
    async readBinary(rel) {
      validateRel(rel)
      try {
        const bytes = await d.readFile(fullOf(rel))
        return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
      } catch (e) { throw wrapError(e, `Не удалось прочитать «${rel}»`) }
    },
    async write(rel, data) {
      if (typeof data === 'string') return adapter.writeFile(rel, data)
      return adapter.writeBinary(rel, data)
    },
    async writeFile(rel, text, options = {}) {
      validateRel(rel)
      const full = fullOf(rel)
      try {
        if (options?.overwrite === false) {
          const parent = dirname(full), name = basename(full)
          let entries = []
          try { entries = await d.readDir(parent) } catch (e) {
            if (!/ENOENT|not found|не найден/i.test(String(e?.message || e))) throw e
          }
          if (entries.some(e => String(e.name).toLowerCase() === name.toLowerCase())) {
            throw new TreeError(`Объект уже существует: «${rel}». Перезапись запрещена.`, 'ALREADY_EXISTS', { path: rel })
          }
        }
        await d.ensureDir(dirname(full))
        await d.writeFile(full, new TextEncoder().encode(text))
      } catch (e) { throw wrapError(e, `Не удалось сохранить «${rel}»`) }
    },
    async writeBinary(rel, bytes, options = {}) {
      validateRel(rel)
      const full = fullOf(rel)
      try {
        if (options?.overwrite === false) {
          const parent = dirname(full), name = basename(full)
          let entries = []
          try { entries = await d.readDir(parent) } catch (e) {
            if (!/ENOENT|not found|не найден/i.test(String(e?.message || e))) throw e
          }
          if (entries.some(e => String(e.name).toLowerCase() === name.toLowerCase())) {
            throw new TreeError(`Объект уже существует: «${rel}». Перезапись запрещена.`, 'ALREADY_EXISTS', { path: rel })
          }
        }
        await d.ensureDir(dirname(full))
        await d.writeFile(full, bytes)
      } catch (e) { throw wrapError(e, `Не удалось сохранить «${rel}»`) }
    },
    async deleteFile(rel) {
      return adapter.remove(rel, { recursive: false })
    },
    async ensureDir(rel) {
      if (!rel) return
      validateRel(rel, { allowRoot: true })
      try { return await d.ensureDir(fullOf(rel)) }
      catch (e) { throw wrapError(e, `Не удалось создать папку «${rel}»`) }
    },
    async createDirectory(rel) {
      validateRel(rel, { allowRoot: false, platform: 'windows', names: true })
      try {
        await d.createDirectory(fullOf(rel))
        await verifyPresent(fullOf(rel), true)
      } catch (e) { throw wrapError(e, `Не удалось создать папку «${rel}»`) }
    },
    async move(from, to) {
      validateRel(from, { allowRoot: false })
      validateRel(to, { allowRoot: false, platform: 'windows', names: true })
      if (from === to) throw new TreeError('Источник и назначение совпадают.', 'INVALID_MOVE')
      if (isDescendant(to, from)) throw new TreeError(`Нельзя перенести «${from}» внутрь «${to}».`, 'MOVE_INTO_SELF')
      try {
        await d.movePath(fullOf(from), fullOf(to))
        await adapter.verifyMove(to, from)
      } catch (e) { throw wrapError(e, `Не удалось переместить «${from}» → «${to}»`) }
    },
    async verifyMove(to, from) {
      validateRel(to, { allowRoot: false })
      validateRel(from, { allowRoot: false })
      await verifyPresent(fullOf(to), true)
      await verifyPresent(fullOf(from), false)
    },
    async copy(from, to) {
      validateRel(from, { allowRoot: false })
      validateRel(to, { allowRoot: false, platform: 'windows', names: true })
      if (from === to) throw new TreeError('Источник и назначение совпадают.', 'INVALID_MOVE')
      if (isDescendant(to, from)) throw new TreeError(`Нельзя скопировать «${from}» внутрь «${to}».`, 'MOVE_INTO_SELF')
      try {
        await d.copyPath(fullOf(from), fullOf(to))
        await verifyPresent(fullOf(to), true)
        await verifyPresent(fullOf(from), true)
      } catch (e) { throw wrapError(e, `Не удалось скопировать «${from}» → «${to}»`) }
    },
    async remove(rel, { recursive = false } = {}) {
      validateRel(rel, { allowRoot: false })
      const full = fullOf(rel)
      try {
        await d.deletePath(full, { recursive: !!recursive })
        await verifyPresent(full, false)
      } catch (e) {
        if (e instanceof TreeError) throw e
        const message = String(e?.message || e)
        if (/NOT_EMPTY|не пуст/i.test(message)) {
          throw new TreeError(`Папка «${rel}» не пуста. Удаление требует подтверждения.`, 'NOT_EMPTY', { cause: e })
        }
        throw wrapError(e, `Не удалось удалить «${rel}»`)
      }
    },
    async resolveImageUrl(src, notePath) {
      const rel = resolveLocalSrc(src, notePath, '')
      if (rel === null) return null
      const full = joinPath(rootPath, rel)
      return d.fileUrl(full)
    },
    async getPermissionState() { return 'granted' },
    async requestPermission() { return 'granted' },
  }
  return adapter
}

// =========================================================================
// Adapter: File System Access API (Chromium browser)
// =========================================================================
function fsaAdapter(dirHandle) {
  const blobUrls = new Map()
  function revokePrefix(prefix) {
    for (const [key, url] of blobUrls) {
      if (key === prefix || key.startsWith(prefix + '/')) {
        try { URL.revokeObjectURL(url) } catch {}
        blobUrls.delete(key)
      }
    }
  }
  function revokeAll() {
    for (const url of blobUrls.values()) {
      try { URL.revokeObjectURL(url) } catch {}
    }
    blobUrls.clear()
  }
  const capabilities = defaultCapabilities({
    caseSensitive: false,
    moveAtomic: false,
    copyAtomic: false,
    transactional: false,
    notes: {
      move: 'Нативное атомарное перемещение в браузере недоступно: выполняется копирование с побайтовой проверкой и только затем удаление источника. Операция не атомарна.',
      copy: 'Копирование рекурсивное; каждый файл проверяется побайтово, при ошибке частичная копия удаляется.',
      remove: 'Удаление непустой папки требует подтверждения (recursive: true).',
    },
    limitations: [
      { key: 'move', text: 'Перемещение = проверенное копирование + удаление источника; не атомарно.' },
      { key: 'copy', text: 'Копирование папок не атомарно.' },
      { key: 'transactional', text: 'Серия перемещений и правка ссылок не являются транзакцией; при сбое выполняется откат.' },
    ],
  })

  function fsaError(error, prefix) {
    if (error instanceof TreeError) return error
    const name = error?.name || error?.code || ''
    if (name === 'NotFoundError') return new TreeError(`${prefix}: объект не найден.`, 'NOT_FOUND', { cause: error })
    if (name === 'NotAllowedError' || name === 'SecurityError') return new TreeError(`${prefix}: нет разрешения на доступ к папке. Нажмите «Разрешить доступ» и подтвердите запрос браузера.`, 'PERMISSION_DENIED', { cause: error })
    if (name === 'InvalidModificationError' || name === 'NoModificationAllowedError') return new TreeError(`${prefix}: папка не пуста или защищена от изменения.`, 'NOT_EMPTY', { cause: error })
    if (name === 'TypeMismatchError') return new TreeError(`${prefix}: тип объекта не соответствует операции.`, 'TYPE_MISMATCH', { cause: error })
    if (name === 'QuotaExceededError') return new TreeError(`${prefix}: недостаточно места в браузере.`, 'QUOTA_EXCEEDED', { cause: error })
    return new TreeError(`${prefix}: ${error?.message || name || 'ошибка файловой системы'}`, name || 'FSA_ERROR', { cause: error })
  }

  async function permissionState() {
    if (typeof dirHandle.queryPermission !== 'function') return 'granted'
    try { return (await dirHandle.queryPermission({ mode: 'readwrite' })) || 'prompt' }
    catch { return 'prompt' }
  }

  async function requirePermission() {
    const state = await permissionState()
    if (state !== 'granted') {
      throw new TreeError('Нет разрешения на доступ к выбранной папке. Нажмите «Разрешить доступ» и подтвердите запрос браузера.', 'PERMISSION_DENIED', { permission: state })
    }
  }

  async function getDirHandle(rel, { create = false } = {}) {
    if (!rel) return dirHandle
    const parts = rel.split('/')
    let cur = dirHandle
    for (const part of parts) {
      try { cur = await cur.getDirectoryHandle(part, { create }) }
      catch (e) { throw fsaError(e, `Не удалось открыть папку «${rel}»`) }
    }
    return cur
  }

  async function lookup(parent, name, { ignoreCase = false } = {}) {
    for await (const entry of parent.values()) {
      if (entry.name === name || (ignoreCase && entry.name.toLowerCase() === name.toLowerCase())) return entry
    }
    return null
  }

  async function sourceEntry(rel) {
    const dir = dirname(rel), name = basename(rel)
    const parent = await getDirHandle(dir, { create: false })
    const entry = await lookup(parent, name)
    if (!entry) throw new TreeError(`Объект не найден: «${rel}».`, 'NOT_FOUND', { path: rel })
    return { parent, entry, name }
  }

  async function assertDestinationFree(parent, destName, { ignoreEntry = null } = {}) {
    for await (const entry of parent.values()) {
      if (ignoreEntry && entry.kind === ignoreEntry.kind && entry.name === ignoreEntry.name) continue
      if (entry.name.toLowerCase() === destName.toLowerCase()) {
        throw new TreeError(`Объект уже существует: «${destName}». Перезапись запрещена.`, 'ALREADY_EXISTS', { path: destName })
      }
    }
  }

  async function assertFileAbsent(rel) {
    const parent = await getDirHandle(dirname(rel), { create: false })
    const name = basename(rel)
    for await (const entry of parent.values()) {
      if (entry.name.toLowerCase() === name.toLowerCase()) {
        throw new TreeError(`Объект уже существует: «${rel}». Перезапись запрещена.`, 'ALREADY_EXISTS', { path: rel })
      }
    }
  }

  async function removeQuietly(parent, name) {
    try { await parent.removeEntry(name, { recursive: true }); return null }
    catch (e) { return e }
  }

  async function copyHandleAndVerify(entry, destParent, destName) {
    if (entry.kind === 'file') {
      const srcFile = await entry.getFile()
      const srcBytes = new Uint8Array(await srcFile.arrayBuffer())
      const fh = await destParent.getFileHandle(destName, { create: true })
      const writable = await fh.createWritable()
      try {
        await writable.write(srcBytes)
        await writable.close()
      } catch (e) {
        try { await writable.abort?.() } catch {}
        throw e
      }
      const verifiedFile = await (await destParent.getFileHandle(destName)).getFile()
      const destBytes = new Uint8Array(await verifiedFile.arrayBuffer())
      if (destBytes.byteLength !== srcBytes.byteLength) {
        throw new TreeError(`Проверка копии не удалась: размеры файла «${entry.name}» не совпадают.`, 'VERIFICATION_FAILED')
      }
      for (let i = 0; i < srcBytes.length; i++) {
        if (srcBytes[i] !== destBytes[i]) {
          throw new TreeError(`Проверка копии не удалась: содержимое файла «${entry.name}» отличается.`, 'VERIFICATION_FAILED')
        }
      }
      return
    }
    // Directory: preserve empty directories and verify every child exists.
    const destDir = await destParent.getDirectoryHandle(destName, { create: true })
    const sourceChildren = []
    for await (const child of entry.values()) sourceChildren.push(child)
    for (const child of sourceChildren) {
      await copyHandleAndVerify(child, destDir, child.name)
    }
    for (const child of sourceChildren) {
      const copied = await lookup(destDir, child.name)
      if (!copied || copied.kind !== child.kind) {
        throw new TreeError(`Проверка копии не удалась: отсутствует «${destName}/${child.name}».`, 'VERIFICATION_FAILED')
      }
    }
  }

  async function copyEntry(from, to) {
    validateRel(from, { allowRoot: false })
    validateRel(to, { allowRoot: false, names: true })
    if (from === to) throw new TreeError('Источник и назначение совпадают.', 'INVALID_MOVE')
    if (isDescendant(to, from)) throw new TreeError(`Нельзя скопировать «${from}» внутрь «${to}».`, 'MOVE_INTO_SELF')
    await requirePermission()
    const { entry } = await sourceEntry(from)
    const destDirRel = dirname(to), destName = basename(to)
    const destParent = await getDirHandle(destDirRel, { create: false })
    await assertDestinationFree(destParent, destName)
    try {
      await copyHandleAndVerify(entry, destParent, destName)
    } catch (e) {
      const cleanup = await removeQuietly(destParent, destName)
      const mapped = fsaError(e, `Не удалось скопировать «${from}» → «${to}»`)
      if (cleanup) mapped.message += ` (не удалось удалить частичную копию: ${cleanup.message || cleanup})`
      throw mapped
    }
  }

  const adapter = {
    kind: 'local',
    dirHandle,
    capabilities,
    async getPermissionState() { return permissionState() },
    async requestPermission() {
      if (typeof dirHandle.requestPermission !== 'function') return permissionState()
      try { return await dirHandle.requestPermission({ mode: 'readwrite' }) }
      catch (e) { throw fsaError(e, 'Не удалось запросить доступ') }
    },
    async listEntries() {
      await requirePermission()
      const out = []
      async function walk(dh, prefix) {
        try {
          for await (const entry of dh.values()) {
            const child = prefix ? `${prefix}/${entry.name}` : entry.name
            if (entry.kind === 'directory') {
              out.push({ path: child, name: entry.name, kind: 'directory' })
              await walk(entry, child)
            } else {
              out.push({ path: child, name: entry.name, kind: isMarkdownName(entry.name) ? 'note' : 'file' })
            }
          }
        } catch (e) { throw fsaError(e, `Не удалось прочитать папку «${prefix || 'корень'}»`) }
      }
      await walk(dirHandle, '')
      return out.sort((a, b) => a.path.localeCompare(b.path))
    },
    async listMarkdownFiles() {
      const entries = await adapter.listEntries()
      const notes = entries.filter(e => e.kind === 'note' && !isExcludedFromNoteTree(e.path))
      const out = []
      for (const e of notes) {
        let modified = 0
        try { modified = (await (await adapter.getFileHandleFor(e.path)).getFile()).lastModified }
        catch { /* metadata is optional */ }
        out.push({ ...fileMeta(e.path), name: noteNameOf(e.name), modified })
      }
      return out.sort((a, b) => (b.modified || 0) - (a.modified || 0))
    },
    async getFileHandleFor(rel) {
      const dir = await getDirHandle(dirname(rel), { create: false })
      try { return await dir.getFileHandle(basename(rel), { create: false }) }
      catch (e) { throw fsaError(e, `Не удалось открыть файл «${rel}»`) }
    },
    async read(rel) { return adapter.readFile(rel) },
    async readFile(rel) {
      validateRel(rel)
      await requirePermission()
      try {
        const fh = await adapter.getFileHandleFor(rel)
        return await (await fh.getFile()).text()
      } catch (e) { throw fsaError(e, `Не удалось прочитать «${rel}»`) }
    },
    async readBinary(rel) {
      validateRel(rel)
      await requirePermission()
      try {
        const fh = await adapter.getFileHandleFor(rel)
        return new Uint8Array(await (await fh.getFile()).arrayBuffer())
      } catch (e) { throw fsaError(e, `Не удалось прочитать «${rel}»`) }
    },
    async write(rel, data) {
      if (typeof data === 'string') return adapter.writeFile(rel, data)
      return adapter.writeBinary(rel, data)
    },
    async writeFile(rel, text, { overwrite = true } = {}) {
      validateRel(rel)
      await requirePermission()
      try {
        if (!overwrite) await assertFileAbsent(rel)
        const dir = await getDirHandle(dirname(rel), { create: true })
        const fh = await dir.getFileHandle(basename(rel), { create: true })
        const w = await fh.createWritable()
        try { await w.write(text); await w.close() }
        catch (e) { try { await w.abort?.() } catch {}; throw e }
        revokePrefix(rel)
      } catch (e) { throw fsaError(e, `Не удалось сохранить «${rel}»`) }
    },
    async writeBinary(rel, bytes, { overwrite = true } = {}) {
      validateRel(rel)
      await requirePermission()
      try {
        if (!overwrite) await assertFileAbsent(rel)
        const dir = await getDirHandle(dirname(rel), { create: true })
        const fh = await dir.getFileHandle(basename(rel), { create: true })
        const w = await fh.createWritable()
        try { await w.write(bytes); await w.close() }
        catch (e) { try { await w.abort?.() } catch {}; throw e }
        revokePrefix(rel)
      } catch (e) { throw fsaError(e, `Не удалось сохранить «${rel}»`) }
    },
    async deleteFile(rel) {
      return adapter.remove(rel, { recursive: false })
    },
    async ensureDir(rel) {
      if (!rel) return
      validateRel(rel, { allowRoot: true })
      await requirePermission()
      try { await getDirHandle(rel, { create: true }) }
      catch (e) { throw fsaError(e, `Не удалось создать папку «${rel}»`) }
    },
    async createDirectory(rel) {
      validateRel(rel, { allowRoot: false, names: true })
      await requirePermission()
      const dir = dirname(rel), name = basename(rel)
      const parent = await getDirHandle(dir, { create: false })
      await assertDestinationFree(parent, name)
      try {
        const created = await parent.getDirectoryHandle(name, { create: true })
        const verified = await lookup(parent, name)
        if (!verified || verified.kind !== 'directory') {
          throw new TreeError(`Проверка создания папки «${rel}» не удалась.`, 'VERIFICATION_FAILED')
        }
        return created
      } catch (e) { throw fsaError(e, `Не удалось создать папку «${rel}»`) }
    },
    async copy(from, to) {
      try {
        await copyEntry(from, to)
        revokePrefix(to)
      } catch (e) { throw e instanceof TreeError ? e : fsaError(e, `Не удалось скопировать «${from}» → «${to}»`) }
    },
    async move(from, to) {
      validateRel(from, { allowRoot: false })
      validateRel(to, { allowRoot: false, names: true })
      if (from === to) throw new TreeError('Источник и назначение совпадают.', 'INVALID_MOVE')
      if (isDescendant(to, from)) throw new TreeError(`Нельзя перенести «${from}» внутрь «${to}».`, 'MOVE_INTO_SELF')
      await requirePermission()
      const { parent: srcParent, entry, name: srcName } = await sourceEntry(from)
      const destParent = await getDirHandle(dirname(to), { create: false })
      const destName = basename(to)
      const sameParent = dirname(from) === dirname(to)
      if (sameParent && srcName !== destName && srcName.toLowerCase() === destName.toLowerCase()) {
        throw new TreeError('Переименование с изменением только регистра в браузере не поддерживается.', 'UNSUPPORTED', { path: to })
      }
      await assertDestinationFree(destParent, destName, { ignoreEntry: sameParent ? entry : null })
      // Copy + verify first. Do NOT delete source until destination verified.
      try {
        await copyHandleAndVerify(entry, destParent, destName)
      } catch (e) {
        const cleanup = await removeQuietly(destParent, destName)
        const mapped = fsaError(e, `Не удалось перенести «${from}» → «${to}»`)
        mapped.message += ' Исходный объект сохранён.'
        if (cleanup) mapped.message += ` Не удалось удалить частичную копию: ${cleanup.message || cleanup}.`
        throw mapped
      }
      // Destination is verified; now remove source.
      try {
        await srcParent.removeEntry(srcName, { recursive: true })
        if (await lookup(srcParent, srcName)) {
          throw new TreeError(`Не удалось удалить источник «${from}» после копирования.`, 'VERIFICATION_FAILED')
        }
      } catch (e) {
        // Source still exists; try to remove the verified destination to avoid
        // leaving duplicate data, and report exactly what failed.
        let cleanupNote = 'копия назначения удалена'
        try {
          await destParent.removeEntry(destName, { recursive: true })
        } catch (cleanupError) {
          cleanupNote = `копия назначения осталась в «${to}» (${cleanupError.message || cleanupError})`
        }
        const mapped = fsaError(e, `Не удалось удалить источник «${from}» после копирования`)
        mapped.message += `. Исходник не удалён; ${cleanupNote}.`
        mapped.sourcePreserved = true
        throw mapped
      }
      revokePrefix(from)
      revokePrefix(to)
    },
    async verifyMove(to, from) {
      validateRel(to, { allowRoot: false })
      validateRel(from, { allowRoot: false })
      const dest = await sourceEntry(to).catch(() => null)
      if (!dest) throw new TreeError(`Проверка не удалась: «${to}» отсутствует после переноса.`, 'VERIFICATION_FAILED')
      const srcExists = await sourceEntry(from).then(() => true).catch(() => false)
      if (srcExists) throw new TreeError(`Проверка не удалась: источник «${from}» всё ещё существует.`, 'VERIFICATION_FAILED')
    },
    async remove(rel, { recursive = false } = {}) {
      validateRel(rel, { allowRoot: false })
      await requirePermission()
      const { parent, entry, name } = await sourceEntry(rel)
      if (entry.kind === 'directory' && !recursive) {
        let nonEmpty = false
        try { for await (const _child of entry.values()) { nonEmpty = true; break } }
        catch (e) { throw fsaError(e, `Не удалось проверить папку «${rel}»`) }
        if (nonEmpty) throw new TreeError(`Папка «${rel}» не пуста. Удаление требует подтверждения.`, 'NOT_EMPTY', { path: rel })
      }
      try {
        await parent.removeEntry(name, { recursive: entry.kind === 'directory' ? !!recursive : false })
        if (await lookup(parent, name)) {
          throw new TreeError(`Проверка удаления «${rel}» не удалась: объект остался.`, 'VERIFICATION_FAILED')
        }
        revokePrefix(rel)
      } catch (e) {
        if (e instanceof TreeError) throw e
        if (entry.kind === 'directory' && !recursive && /not empty|InvalidModification|NoModification/i.test(String(e.name || e.message))) {
          throw new TreeError(`Папка «${rel}» не пуста. Удаление требует подтверждения.`, 'NOT_EMPTY', { cause: e })
        }
        throw fsaError(e, `Не удалось удалить «${rel}»`)
      }
    },
    async resolveImageUrl(src, notePath) {
      const rel = resolveLocalSrc(src, notePath, '')
      if (!rel) return null
      if (blobUrls.has(rel)) return blobUrls.get(rel)
      try {
        await requirePermission()
        const fh = await adapter.getFileHandleFor(rel)
        const file = await (await fh.getFile())
        const url = URL.createObjectURL(file)
        blobUrls.set(rel, url)
        return url
      } catch { return null }
    },
    dispose() { revokeAll() },
  }
  return adapter
}

// =========================================================================
// Adapter: Yandex Disk
// =========================================================================
function yandexAdapter(token, rootPath) {
  const root = normSlash(rootPath)
  const capabilities = defaultCapabilities({
    caseSensitive: true,
    moveAtomic: false,
    copyAtomic: false,
    transactional: false,
    notes: {
      move: 'Перемещение на Яндекс Диске — асинхронная серверная операция. При обрыве связи результат сверяется с удалённым состоянием; серия перемещений и правка ссылок не атомарны.',
      copy: 'Копирование — асинхронная серверная операция; при неизвестном статусе состояние сверяется перед повтором.',
      remove: 'Удаление непустой папки требует подтверждения (recursive: true).',
    },
    limitations: [
      { key: 'move', text: 'Перемещение асинхронное; операция может завершиться после ответа API, статус ожидается и проверяется.' },
      { key: 'transactional', text: 'План перемещения и обновление ссылок не являются транзакцией.' },
    ],
  })
  const full = rel => joinPath(root, rel)

  function yError(error, prefix) {
    if (error instanceof TreeError) return error
    if (error?.conflict || error?.status === 409 || error?.errorCode === 'DiskPathExistsError' || error?.errorCode === 'DiskResourceAlreadyExistsError') {
      return new TreeError(`${prefix}: объект уже существует (перезапись запрещена).`, 'ALREADY_EXISTS', { cause: error })
    }
    if (error?.status === 404 || error?.errorCode === 'DiskNotFoundError') {
      return new TreeError(`${prefix}: объект не найден на Яндекс Диске.`, 'NOT_FOUND', { cause: error })
    }
    if (error?.status === 401 || error?.status === 403) {
      return new TreeError(`${prefix}: Яндекс Диск отклонил токен или доступ.`, 'PERMISSION_DENIED', { cause: error })
    }
    if (error?.network || error?.uncertain) {
      return new TreeError(`${prefix}: ${error.message || 'сетевая ошибка'}`, 'NETWORK_ERROR', { cause: error })
    }
    return new TreeError(`${prefix}: ${error?.message || 'ошибка Яндекс Диска'}`, error?.status ? `HTTP_${error.status}` : 'YANDEX_ERROR', { cause: error })
  }

  async function reconcileTransfer({ copy, fromFull, toFull, originalError }) {
    let src = null, dst = null
    try {
      src = await yandex.getResourceOrNull(token, fromFull)
      dst = await yandex.getResourceOrNull(token, toFull)
    } catch (checkError) {
      const err = yError(originalError, `Не удалось выполнить операцию «${fromFull}» → «${toFull}»`)
      err.message += `. Не удалось проверить удалённое состояние: ${checkError.message}. Не повторяйте операцию до проверки вручную.`
      err.uncertain = true
      throw err
    }
    if (dst && !copy && !src) return // move completed despite lost response
    if (dst && copy && src) return // copy completed, source remains
    if (dst && (!src || copy)) return
    if (!dst && src) {
      const err = yError(originalError, `Операция не выполнена: «${fromFull}» → «${toFull}»`)
      err.notApplied = true
      err.message += '. Удалённое состояние не изменилось; можно повторить после устранения причины.'
      throw err
    }
    if (dst && src && !copy) {
      const err = new TreeError(`Неясное состояние после операции «${fromFull}» → «${toFull}»: существуют и источник, и назначение. Проверьте папку вручную.`, 'UNCERTAIN_STATE', { cause: originalError })
      err.uncertain = true
      throw err
    }
    const err = yError(originalError, `Операция «${fromFull}» → «${toFull}»`)
    err.message += '. Не удалось подтвердить удалённое состояние; проверьте папку вручную.'
    err.uncertain = true
    throw err
  }

  async function verifyMove(to, from) {
    validateRel(to, { allowRoot: false })
    validateRel(from, { allowRoot: false })
    const dst = await yandex.getResourceOrNull(token, full(to))
    const src = await yandex.getResourceOrNull(token, full(from))
    if (!dst) throw new TreeError(`Проверка не удалась: «${to}» отсутствует на Яндекс Диске.`, 'VERIFICATION_FAILED')
    if (src) throw new TreeError(`Проверка не удалась: источник «${from}» всё ещё существует на Яндекс Диске.`, 'VERIFICATION_FAILED')
  }

  function checkFromTo(from, to, action) {
    validateRel(from, { allowRoot: false })
    validateRel(to, { allowRoot: false, platform: 'yandex', names: true })
    if (from === to) throw new TreeError('Источник и назначение совпадают.', 'INVALID_MOVE')
    if (isDescendant(to, from)) throw new TreeError(`Нельзя ${action} «${from}» внутрь «${to}».`, 'MOVE_INTO_SELF')
  }

  async function requireParentFolder(to) {
    const parent = dirname(to)
    if (!parent) return
    const res = await yandex.getResourceOrNull(token, full(parent))
    if (!res || res.type !== 'dir') {
      throw new TreeError(`Папка назначения не найдена на Яндекс Диске: «${parent}».`, 'NOT_FOUND', { path: parent })
    }
  }

  const adapter = {
    kind: 'yandex',
    capabilities,
    async listEntries() {
      try {
        const items = await yandex.listFiles(token, root)
        const out = []
        const prefix = root ? root + '/' : ''
        for (const it of items) {
          let rel = it.path
          if (prefix && rel.startsWith(prefix)) rel = rel.slice(prefix.length)
          else if (rel === root) continue
          rel = rel.replace(/^\/+/, '')
          if (!rel) continue
          try { assertValidPath(rel, { allowRoot: false }) } catch { continue }
          const node = { path: rel, name: it.name, kind: it.type === 'dir' ? 'directory' : (isMarkdownName(it.name) ? 'note' : 'file') }
          const modified = Date.parse(it.modified)
          if (Number.isFinite(modified) && modified) node.modified = modified
          out.push(node)
        }
        return out.sort((a, b) => a.path.localeCompare(b.path))
      } catch (e) { throw yError(e, 'Не удалось получить список файлов Яндекс Диска') }
    },
    async listMarkdownFiles() {
      return markdownFromEntries(await adapter.listEntries())
    },
    async read(rel) { return adapter.readFile(rel) },
    async readFile(rel) {
      validateRel(rel)
      try { return new TextDecoder().decode(await yandex.downloadFile(token, full(rel))) }
      catch (e) { throw yError(e, `Не удалось прочитать «${rel}» с Яндекс Диска`) }
    },
    async readBinary(rel) {
      validateRel(rel)
      try { return await yandex.downloadFile(token, full(rel)) }
      catch (e) { throw yError(e, `Не удалось прочитать «${rel}» с Яндекс Диска`) }
    },
    async write(rel, data) {
      if (typeof data === 'string') return adapter.writeFile(rel, data)
      return adapter.writeBinary(rel, data)
    },
    async writeFile(rel, text, { overwrite = true } = {}) {
      validateRel(rel)
      try { await yandex.uploadFile(token, full(rel), new TextEncoder().encode(text), { overwrite: overwrite !== false }) }
      catch (e) { throw yError(e, `Не удалось сохранить «${rel}» на Яндекс Диске`) }
    },
    async writeBinary(rel, bytes, { overwrite = true } = {}) {
      validateRel(rel)
      try { await yandex.uploadFile(token, full(rel), bytes, { overwrite: overwrite !== false }) }
      catch (e) { throw yError(e, `Не удалось сохранить «${rel}» на Яндекс Диске`) }
    },
    async deleteFile(rel) {
      return adapter.remove(rel, { recursive: false })
    },
    async ensureDir(rel) {
      if (!rel) return
      validateRel(rel, { allowRoot: true })
      try { await yandex.ensureFolder(token, full(rel)) }
      catch (e) { throw yError(e, `Не удалось создать папку «${rel}» на Яндекс Диске`) }
    },
    async createDirectory(rel) {
      validateRel(rel, { allowRoot: false, platform: 'yandex', names: true })
      const target = full(rel)
      try {
        const existing = await yandex.getResourceOrNull(token, target)
        if (existing) throw new TreeError(`Папка уже существует: «${rel}».`, 'ALREADY_EXISTS', { path: rel })
        const parent = dirname(target)
        if (parent) await yandex.ensureFolder(token, parent)
        await yandex.createDirectory(token, target)
        const verified = await yandex.getResourceOrNull(token, target)
        if (!verified || verified.type !== 'dir') {
          throw new TreeError(`Проверка создания папки «${rel}» на Яндекс Диске не удалась.`, 'VERIFICATION_FAILED')
        }
      } catch (e) { throw yError(e, `Не удалось создать папку «${rel}» на Яндекс Диске`) }
    },
    async move(from, to) {
      checkFromTo(from, to, 'перенести')
      const fromFull = full(from), toFull = full(to)
      try {
        const src = await yandex.getResourceOrNull(token, fromFull)
        if (!src) throw new TreeError(`Источник не найден на Яндекс Диске: «${from}».`, 'NOT_FOUND', { path: from })
        const dst = await yandex.getResourceOrNull(token, toFull)
        if (dst) throw new TreeError(`Объект уже существует на Яндекс Диске: «${to}».`, 'ALREADY_EXISTS', { path: to })
        await requireParentFolder(to)
        try {
          await yandex.transferResource(token, fromFull, toFull, false)
        } catch (e) {
          if (e?.conflict || e?.status === 409) throw e
          if (e?.uncertain || e?.network || e?.timeout || e?.unknownStatus) {
            await reconcileTransfer({ copy: false, fromFull, toFull, originalError: e })
            return
          }
          throw e
        }
        await verifyMove(to, from)
      } catch (e) { throw yError(e, `Не удалось переместить «${from}» → «${to}» на Яндекс Диске`) }
    },
    async verifyMove(to, from) {
      try { await verifyMove(to, from) }
      catch (e) { throw yError(e, `Проверка перемещения «${from}» → «${to}» не удалась`) }
    },
    async copy(from, to) {
      checkFromTo(from, to, 'скопировать')
      const fromFull = full(from), toFull = full(to)
      try {
        const src = await yandex.getResourceOrNull(token, fromFull)
        if (!src) throw new TreeError(`Источник не найден на Яндекс Диске: «${from}».`, 'NOT_FOUND', { path: from })
        const dst = await yandex.getResourceOrNull(token, toFull)
        if (dst) throw new TreeError(`Объект уже существует на Яндекс Диске: «${to}».`, 'ALREADY_EXISTS', { path: to })
        await requireParentFolder(to)
        try {
          await yandex.transferResource(token, fromFull, toFull, true)
        } catch (e) {
          if (e?.conflict || e?.status === 409) throw e
          if (e?.uncertain || e?.network || e?.timeout || e?.unknownStatus) {
            await reconcileTransfer({ copy: true, fromFull, toFull, originalError: e })
            return
          }
          throw e
        }
        const verified = await yandex.getResourceOrNull(token, toFull)
        if (!verified) throw new TreeError(`Проверка копирования «${from}» → «${to}» не удалась: назначение отсутствует.`, 'VERIFICATION_FAILED')
        const sourceStill = await yandex.getResourceOrNull(token, fromFull)
        if (!sourceStill) throw new TreeError(`Проверка копирования не удалась: источник «${from}» исчез.`, 'VERIFICATION_FAILED')
      } catch (e) { throw yError(e, `Не удалось скопировать «${from}» → «${to}» на Яндекс Диске`) }
    },
    async remove(rel, { recursive = false } = {}) {
      validateRel(rel, { allowRoot: false })
      const target = full(rel)
      try {
        const res = await yandex.getResourceOrNull(token, target)
        if (!res) throw new TreeError(`Объект не найден на Яндекс Диске: «${rel}».`, 'NOT_FOUND', { path: rel })
        if (res.type === 'dir' && !recursive) {
          const children = await yandex.listDirectory(token, target)
          if (children.length > 0) {
            throw new TreeError(`Папка «${rel}» не пуста. Удаление требует подтверждения.`, 'NOT_EMPTY', { path: rel })
          }
        }
        await yandex.deletePath(token, target)
        const still = await yandex.getResourceOrNull(token, target)
        if (still) throw new TreeError(`Проверка удаления «${rel}» не удалась: объект остался на Яндекс Диске.`, 'VERIFICATION_FAILED')
      } catch (e) { throw yError(e, `Не удалось удалить «${rel}» с Яндекс Диска`) }
    },
    async resolveImageUrl(src, notePath) {
      const rel = resolveLocalSrc(src, notePath, '')
      if (!rel) return null
      const key = full(rel)
      if (_blobCache.has(key)) return _blobCache.get(key)
      try {
        const bytes = await yandex.downloadFile(token, key)
        const ext = extOf(key) || 'png'
        const mime = ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`
        const blob = new Blob([bytes], { type: mime })
        const url = URL.createObjectURL(blob)
        _blobCache.set(key, url)
        return url
      } catch { return null }
    },
    async getPermissionState() { return 'granted' },
    async requestPermission() { return 'granted' },
  }
  return adapter
}

// =========================================================================
// Public API
// =========================================================================

export function isProjectOpen() { return project.mode !== 'vault' && _adapter !== null }

export function projectKind() { return _adapter?.kind || null }

/** Expose the active adapter so other modules (e.g. SyncDialog's image
 *  import) can read/write project files. Returns null in vault mode. */
export function getAdapter() { return _adapter }

/** Capabilities of the active project adapter (or null in vault mode). */
export function getProjectCapabilities() { return _adapter?.capabilities || null }

/** Open a folder already authorized by the Electron launch handler. */
export function openLaunchedProject(rootPath) {
  _setAdapter('local', electronAdapter(rootPath), basename(rootPath), rootPath, '')
}

/** Open a local folder project (picker). Returns true on success. */
export async function openLocalProject() {
  let adapter = null
  let rootName = ''
  let rootPath = ''
  if (isElectron()) {
    const picked = await window.desktop.openFolderPicker()
    if (!picked) return false
    rootPath = picked
    rootName = basename(picked)
    adapter = electronAdapter(rootPath)
  } else if (hasFSA()) {
    const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' })
    rootName = dirHandle.name
    rootPath = dirHandle.name
    adapter = fsaAdapter(dirHandle)
  } else {
    throw new Error('This browser cannot open local folders. Run as the Electron desktop app, or use a Chromium-based browser.')
  }
  _setAdapter('local', adapter, rootName, rootPath, '')
  addRecentProject({
    id: 'local:' + rootPath,
    kind: 'local',
    label: rootName,
    path: rootPath,
  })
  return true
}

/** Open a Yandex Disk folder project. */
export async function openYandexProject(token, path) {
  const cleanPath = normSlash(path) || 'ObsidianNotes'
  // Verify the folder is accessible (will be created on first upload if missing).
  await yandex.verifyToken(token)
  await yandex.ensureFolder(token, cleanPath)
  const adapter = yandexAdapter(token, cleanPath)
  const label = basename(cleanPath) || cleanPath
  _setAdapter('yandex', adapter, label, cleanPath, token)
  addRecentProject({
    id: 'yandex:' + cleanPath,
    kind: 'yandex',
    label,
    path: cleanPath,
    token,
  })
  return true
}

function clearBlobCache() {
  for (const url of _blobCache.values()) {
    try { URL.revokeObjectURL(url) } catch {}
  }
  _blobCache.clear()
}

export function closeProject() {
  // Revoke any cached blob URLs.
  clearBlobCache()
  try { _adapter?.dispose?.() } catch {}
  _adapter = null
  project.mode = 'vault'
  project.rootName = ''
  project.rootPath = ''
  project.yandexToken = ''
  project.note = null
}

function _setAdapter(mode, adapter, rootName, rootPath, token) {
  clearBlobCache()
  try { _adapter?.dispose?.() } catch {}
  _adapter = adapter
  project.mode = mode
  project.rootName = rootName
  project.rootPath = rootPath
  project.yandexToken = token
  project.note = null
}

// ---- recent projects (localStorage-backed) -------------------------------
const RECENT_KEY = 'obsidian_notes_recent_projects'
const LAST_KEY = 'obsidian_notes_last_project'

function _readRecent() {
  try { return JSON.parse(profileStorage.getItem(RECENT_KEY) || '[]') }
  catch { return [] }
}

function _writeRecent(list) {
  profileStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 10)))
}

export function getRecentProjects() { return _readRecent() }

export function addRecentProject(entry) {
  const list = _readRecent().filter(p => p.id !== entry.id)
  list.unshift({ ...entry, openedAt: Date.now() })
  _writeRecent(list)
  profileStorage.setItem(LAST_KEY, entry.id)
}

export function removeRecentProject(id) {
  _writeRecent(_readRecent().filter(p => p.id !== id))
  if (profileStorage.getItem(LAST_KEY) === id) profileStorage.removeItem(LAST_KEY)
}

export function clearRecentProjects() {
  _writeRecent([])
  profileStorage.removeItem(LAST_KEY)
}

/** Try to reopen the last-used project on startup. Only Yandex projects can
 *  be fully restored automatically — local folder handles require re-pick. */
export async function reopenLastProject() {
  const lastId = profileStorage.getItem(LAST_KEY)
  if (!lastId) return false
  const entry = _readRecent().find(p => p.id === lastId)
  if (!entry) return false
  return reopenRecentProject(entry)
}

export async function reopenRecentProject(entry) {
  if (!entry) return false
  if (entry.kind === 'yandex' && entry.token) {
    await openYandexProject(entry.token, entry.path)
    return true
  }
  if (entry.kind === 'local') throw new Error('LOCAL_REPICK_NEEDED')
  return false
}

// ---- file operations (delegate to the active adapter) --------------------

export async function listProjectEntries() {
  if (!_adapter) return []
  return _adapter.listEntries()
}

export async function listProjectNotes() {
  if (!_adapter) return []
  return _adapter.listMarkdownFiles()
}

export async function readProjectFile(rel) {
  return _adapter.readFile(rel)
}

export async function readProjectBinary(rel) {
  return _adapter.readBinary(rel)
}

export async function writeProjectFile(rel, text, options) {
  await _adapter.writeFile(rel, text, options)
}

export async function writeProjectBinary(rel, bytes, options) {
  await _adapter.writeBinary(rel, bytes, options)
}

export async function deleteProjectFile(rel) {
  await _adapter.remove(rel, { recursive: false })
}

export async function ensureProjectDir(rel) {
  if (!_adapter) return
  await requireCapability(_adapter.capabilities, 'createDirectory', 'Создание папок')
  await _adapter.ensureDir(rel)
}

export async function createProjectDirectory(rel) {
  if (!_adapter) throw new TreeError('Проект не открыт.', 'NO_PROJECT')
  await requireCapability(_adapter.capabilities, 'createDirectory', 'Создание папок')
  await _adapter.createDirectory(rel)
}

export async function moveProjectEntry(from, to) {
  if (!_adapter) throw new TreeError('Проект не открыт.', 'NO_PROJECT')
  await requireCapability(_adapter.capabilities, 'move', 'Перемещение')
  await _adapter.move(from, to)
}

export async function copyProjectEntry(from, to) {
  if (!_adapter) throw new TreeError('Проект не открыт.', 'NO_PROJECT')
  await requireCapability(_adapter.capabilities, 'copy', 'Копирование')
  await _adapter.copy(from, to)
}

export async function removeProjectEntry(rel, { recursive = false } = {}) {
  if (!_adapter) throw new TreeError('Проект не открыт.', 'NO_PROJECT')
  await requireCapability(_adapter.capabilities, 'remove', 'Удаление')
  await _adapter.remove(rel, { recursive })
}

export async function getProjectPermissionState() {
  if (!_adapter) return 'granted'
  return _adapter.getPermissionState ? _adapter.getPermissionState() : 'granted'
}

export async function requestProjectPermission() {
  if (!_adapter) return 'granted'
  return _adapter.requestPermission ? _adapter.requestPermission() : 'granted'
}

/**
 * Insert an image into the active project. Copies the file into the
 * project's `attachments/` folder and returns the markdown snippet.
 */
export async function insertProjectImage(file, notePath) {
  if (!_adapter) {
    // Vault mode: embed as data URL so it persists in profileStorage.
    const dataUrl = await fileToDataUrl(file)
    return `![${file.name}](${dataUrl})`
  }
  const safe = sanitizeFileName(file.name)
  const rel = joinPath(ATTACHMENTS_DIR, safe)
  const bytes = new Uint8Array(await file.arrayBuffer())
  await _adapter.writeBinary(rel, bytes, { overwrite: true })
  return `![${stripExt(safe)}](${rel})`
}

/**
 * Resolve an <img src> value to a usable URL, given the note's relPath.
 * Returns the original src for absolute URLs / data: URLs.
 */
export async function resolveImageUrl(src, notePath) {
  if (!src) return src
  if (/^(https?:|data:|blob:|file:)/i.test(src)) return src
  if (!_adapter) return src
  try { return await _adapter.resolveImageUrl(src, notePath) || src }
  catch { return src }
}

/** Pick a sensible relative filename for a brand-new note. */
export function suggestNotePath(name, folder = '') {
  const base = sanitizeFileName(name || 'untitled') || 'untitled'
  return joinPath(folder, base + '.md')
}

// ---- internals -----------------------------------------------------------

/**
 * Resolve a relative `src` (from a markdown ![](src)) against the note's
 * folder. Rejects paths escaping the project root.
 *
 * Conventions preserved for compatibility:
 *   ./foo.png, ../foo.png → relative to note folder
 *   /foo.png              → project root
 *   dir/foo.png           → project-root relative (e.g. attachments/...)
 *   foo.png               → relative to note folder
 */
function resolveLocalSrc(src, notePath, rootPath) {
  const raw = String(src || '').replace(/\\/g, '/')
  if (!raw || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(raw)) return raw
  const noteDir = dirname(notePath)
  let rest = raw
  let baseParts = []
  if (rest.startsWith('/')) {
    rest = rest.replace(/^\/+/, '')
    baseParts = []
  } else if (rest.startsWith('./') || rest.startsWith('../')) {
    baseParts = noteDir ? noteDir.split('/') : []
  } else if (rest.includes('/')) {
    baseParts = []
  } else {
    baseParts = noteDir ? noteDir.split('/') : []
  }
  const stack = baseParts.slice()
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!stack.length) return null
      stack.pop()
    } else stack.push(part)
  }
  const rel = stack.join('/')
  if (!rel) return null
  return rootPath ? joinPath(rootPath, rel) : rel
}

function sanitizeFileName(name) {
  return (name || '').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_').slice(0, 120)
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(fr.result)
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(file)
  })
}

export { isImageName, sanitizeFileName, joinPath, dirname, basename }
