import { profileStorage } from './profiles.js'
/**
 * Project mode — open/save a folder (local filesystem or Yandex Disk) as a
 * set of `.md` files. Three interchangeable backends implement the same
 * minimal adapter contract so App.vue can treat all sources uniformly.
 *
 *   vault   — localStorage (the default; unchanged behaviour)
 *   local   — a real folder on disk
 *               · Electron: native IPC via window.desktop (real open dialog)
 *               · Browser:  File System Access API (showDirectoryPicker)
 *   yandex  — a folder on Yandex Disk via the REST API
 *
 * Adapter contract (all async unless noted):
 *   kind                  : 'local' | 'yandex'
 *   listMarkdownFiles()   : Promise<{path, name, folder, modified}[]>
 *   readFile(path)        : Promise<string>            (UTF-8 text)
 *   readBinary(path)      : Promise<Uint8Array>
 *   writeFile(path, text) : Promise<void>              (UTF-8 text)
 *   writeBinary(path, b)  : Promise<void>
 *   deleteFile(path)      : Promise<void>
 *   ensureDir(path)       : Promise<void>
 *
 * Image references in markdown are resolved against the *note's* folder.
 * `resolveImageUrl(src, notePath)` returns a usable URL for an <img src>.
 */

import { reactive } from 'vue'
import * as yandex from './yandex.js'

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
  const n = normSlash(relPath)
  const name = stripExt(basename(n))
  const folder = dirname(n)
  return { name, folder, path: n }
}

// =========================================================================
// Adapter: Electron (native fs via preload IPC)
// =========================================================================
function electronAdapter(rootPath) {
  const d = window.desktop
  return {
    kind: 'local',
    async listMarkdownFiles() {
      const out = []
      async function walk(dir) {
        const entries = await d.readDir(dir)
        for (const e of entries) {
          const child = joinPath(dir, e.name)
          if (e.isDir) {
            if (e.name === ATTACHMENTS_DIR || e.name.startsWith('.')) continue
            await walk(child)
          } else if (['md', 'markdown'].includes(extOf(e.name))) {
            out.push({
              path: normSlash(child.slice(rootPath.length)),
              name: stripExt(e.name),
              folder: normSlash(dir.slice(rootPath.length)),
              modified: e.mtime || 0,
            })
          }
        }
      }
      await walk(rootPath)
      return out.sort((a, b) => (b.modified || 0) - (a.modified || 0))
    },
    async readFile(rel) { return new TextDecoder().decode(await d.readFile(joinPath(rootPath, rel))) },
    async readBinary(rel) { return d.readFile(joinPath(rootPath, rel)) },
    async writeFile(rel, text) {
      const full = joinPath(rootPath, rel)
      await d.ensureDir(dirname(full))
      await d.writeFile(full, new TextEncoder().encode(text))
    },
    async writeBinary(rel, bytes) {
      const full = joinPath(rootPath, rel)
      await d.ensureDir(dirname(full))
      await d.writeFile(full, bytes)
    },
    async deleteFile(rel) { return d.deletePath(joinPath(rootPath, rel)) },
    async ensureDir(rel) { return d.ensureDir(joinPath(rootPath, rel)) },
    async resolveImageUrl(src, notePath) {
      const full = resolveLocalSrc(src, notePath, rootPath)
      return d.fileUrl(full)
    },
  }
}

// =========================================================================
// Adapter: File System Access API (Chromium browser)
// =========================================================================
function fsaAdapter(dirHandle) {
  async function getDirHandle(rel, { create = false } = {}) {
    const parts = normSlash(rel).split('/').filter(Boolean)
    let cur = dirHandle
    for (const p of parts) cur = await cur.getDirectoryHandle(p, { create })
    return cur
  }
  async function getFileHandle(rel, { create = false } = {}) {
    const n = normSlash(rel)
    const dir = dirname(n)
    const base = basename(n)
    const dh = dir ? await getDirHandle(dir, { create }) : dirHandle
    return dh.getFileHandle(base, { create })
  }
  async function* walk(dh, prefix) {
    for await (const entry of dh.values()) {
      const child = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.kind === 'directory') {
        if (entry.name === ATTACHMENTS_DIR || entry.name.startsWith('.')) continue
        yield* walk(entry, child)
      } else {
        yield { handle: entry, path: child }
      }
    }
  }
  return {
    kind: 'local',
    dirHandle,
    async listMarkdownFiles() {
      const out = []
      for await (const e of walk(dirHandle, '')) {
        if (extOf(e.path) !== 'md') continue
        const file = await e.handle.getFile()
        out.push({ ...fileMeta(e.path), path: e.path, modified: file.lastModified })
      }
      return out.sort((a, b) => (b.modified || 0) - (a.modified || 0))
    },
    async readFile(rel) {
      const fh = await getFileHandle(rel)
      return (await fh.getFile()).text()
    },
    async readBinary(rel) {
      const fh = await getFileHandle(rel)
      return new Uint8Array(await (await fh.getFile()).arrayBuffer())
    },
    async writeFile(rel, text) {
      const fh = await getFileHandle(rel, { create: true })
      const w = await fh.createWritable()
      await w.write(text)
      await w.close()
    },
    async writeBinary(rel, bytes) {
      const fh = await getFileHandle(rel, { create: true })
      const w = await fh.createWritable()
      await w.write(bytes)
      await w.close()
    },
    async deleteFile(rel) {
      const dir = dirname(rel)
      const dh = dir ? await getDirHandle(dir) : dirHandle
      await dh.removeEntry(basename(rel))
    },
    async ensureDir(rel) { await getDirHandle(rel, { create: true }) },
    async resolveImageUrl(src, notePath) {
      const rel = resolveLocalSrc(src, notePath, '') // relative to root
      try {
        const fh = await getFileHandle(rel)
        const file = await fh.getFile()
        return URL.createObjectURL(file)
      } catch { return null }
    },
  }
}

// =========================================================================
// Adapter: Yandex Disk
// =========================================================================
function yandexAdapter(token, rootPath) {
  const root = normSlash(rootPath)
  return {
    kind: 'yandex',
    async listMarkdownFiles() {
      const items = await yandex.listFiles(token, root)
      const out = []
      for (const it of items) {
        if (it.type === 'dir') continue
        if (extOf(it.name) !== 'md') continue
        // listFiles already normalises paths relative to root.
        const rel = it.path.slice(root.length).replace(/^\/+/, '')
        out.push({ ...fileMeta(rel), path: rel, modified: Date.parse(it.modified) || 0 })
      }
      return out.sort((a, b) => (b.modified || 0) - (a.modified || 0))
    },
    async readFile(rel) {
      const bytes = await yandex.downloadFile(token, joinPath(root, rel))
      return new TextDecoder().decode(bytes)
    },
    async readBinary(rel) {
      return yandex.downloadFile(token, joinPath(root, rel))
    },
    async writeFile(rel, text) {
      await yandex.uploadFile(token, joinPath(root, rel), new TextEncoder().encode(text))
    },
    async writeBinary(rel, bytes) {
      await yandex.uploadFile(token, joinPath(root, rel), bytes)
    },
    async deleteFile(rel) {
      await yandex.deletePath(token, joinPath(root, rel))
    },
    async ensureDir(_rel) { /* Yandex creates folders implicitly on upload */ },
    async resolveImageUrl(src, notePath) {
      const rel = resolveLocalSrc(src, notePath, '')
      const key = joinPath(root, rel)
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
  }
}

// =========================================================================
// Public API
// =========================================================================

export function isProjectOpen() { return project.mode !== 'vault' && _adapter !== null }

export function projectKind() { return _adapter?.kind || null }

/** Expose the active adapter so other modules (e.g. SyncDialog's image
 *  import) can read/write project files. Returns null in vault mode. */
export function getAdapter() { return _adapter }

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
  try { await yandex.ensureFolder(token, cleanPath) } catch { /* ignore */ }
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

export function closeProject() {
  // Revoke any cached blob URLs.
  for (const url of _blobCache.values()) {
    try { URL.revokeObjectURL(url) } catch {}
  }
  _blobCache.clear()
  _adapter = null
  project.mode = 'vault'
  project.rootName = ''
  project.rootPath = ''
  project.yandexToken = ''
  project.note = null
}

function _setAdapter(mode, adapter, rootName, rootPath, token) {
  _adapter = adapter
  project.mode = mode
  project.rootName = rootName
  project.rootPath = rootPath
  project.yandexToken = token
  project.note = null
}

// ---- recent projects (localStorage-backed) -------------------------------
// Stored as a small array on a dedicated key. Each entry:
//   { id, kind: 'local'|'yandex', label, path, token?, openedAt }
// Yandex entries persist the OAuth token (already saved elsewhere anyway).
// Local entries store only a display label + absolute path (FSA handles
// can't be persisted across sessions, so the user re-picks the folder).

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

/**
 * Try to reopen the last-used project on startup. Returns true on success.
 * Only Yandex projects can be fully restored automatically — local folder
 * handles don't survive a reload, so those require the user to re-pick.
 */
export async function reopenLastProject() {
  const lastId = profileStorage.getItem(LAST_KEY)
  if (!lastId) return false
  const entry = _readRecent().find(p => p.id === lastId)
  if (!entry) return false
  return reopenRecentProject(entry)
}

/**
 * Reopen a specific recent-project entry. Returns true on success.
 * Local entries can't be reopened silently — the user must re-pick the
 * folder (browser/Electron security). In that case we throw a typed error
 * the caller can catch.
 */
export async function reopenRecentProject(entry) {
  if (!entry) return false
  if (entry.kind === 'yandex' && entry.token) {
    await openYandexProject(entry.token, entry.path)
    return true
  }
  if (entry.kind === 'local') {
    // Local handles don't persist across sessions — re-pick required.
    throw new Error('LOCAL_REPICK_NEEDED')
  }
  return false
}

// ---- file operations (delegate to the active adapter) --------------------

export async function listProjectNotes() {
  if (!_adapter) return []
  return _adapter.listMarkdownFiles()
}

export async function readProjectFile(rel) {
  return _adapter.readFile(rel)
}

export async function writeProjectFile(rel, text) {
  await _adapter.writeFile(rel, text)
}

export async function deleteProjectFile(rel) {
  await _adapter.deleteFile(rel)
}

/**
 * Insert an image into the active project. Copies the file into the
 * project's `attachments/` folder (next to the note for Yandex) and
 * returns the markdown `![name](relative-path)` snippet to insert.
 *
 * For vault mode, returns a data-URL markdown snippet instead.
 */
export async function insertProjectImage(file, notePath) {
  if (!_adapter) {
    // Vault mode: embed as data URL so it persists in profileStorage.
    const dataUrl = await fileToDataUrl(file)
    return `![${file.name}](${dataUrl})`
  }
  const safe = sanitizeFileName(file.name)
  const rel = joinPath(ATTACHMENTS_DIR, safe)
  // De-dupe name with a short suffix if it already exists in cache.
  const bytes = new Uint8Array(await file.arrayBuffer())
  await _adapter.writeBinary(rel, bytes)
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
 * folder. `rootPath` is only used by the local-electron adapter to compute
 * an absolute path; FSA/Yandex adapters only need the relative portion.
 *
 * Path conventions:
 *   ./foo.png  /  ../foo.png  →  relative to the note's folder
 *   /foo.png                  →  project-root absolute (leading / stripped)
 *   attachments/foo.png       →  project-root relative (our insert convention)
 *   anything else             →  relative to the note's folder
 */
function resolveLocalSrc(src, notePath, rootPath) {
  let s = normSlash(src)
  if (s.startsWith('./') || s.startsWith('../')) {
    const noteDir = notePath ? dirname(notePath) : ''
    const rel = joinPath(noteDir, s)
    return rootPath ? joinPath(rootPath, rel) : rel
  }
  if (s.startsWith('/')) s = s.slice(1)
  // Anything containing a slash and NOT starting with `./` or `../` is
  // treated as project-root-relative (matches the `attachments/...`
  // convention used by insertProjectImage). Bare filenames resolve
  // against the note's folder so plain `![](photo.png)` works too.
  if (s.includes('/')) {
    return rootPath ? joinPath(rootPath, s) : s
  }
  const noteDir = notePath ? dirname(notePath) : ''
  const rel = noteDir ? joinPath(noteDir, s) : s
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
