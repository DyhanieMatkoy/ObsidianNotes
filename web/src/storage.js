import { rememberAccounts } from './accounts.js'
import { profileStorage } from './profiles.js'
import {
  TreeError, assertValidPath, assertValidName, basename, dirname,
  splitName, isDescendant, isSameOrDescendant, validateMove,
  defaultCapabilities,
} from './tree.js'

/**
 * Internal vault storage.
 *
 * Current on-disk format (single localStorage key, version 2):
 *   {
 *     version: 2,
 *     revision: <monotonic number>,
 *     updatedAt: <ISO string>,
 *     notes: { <id>: { id, name, content, encrypted, folder, format, source,
 *                      sourceProjectId?, sourceColumnId?, sourceTaskId?,
 *                      created, modified } },
 *     folders: ['A', 'A/B', ...]   // explicit folders (empty folders included)
 *   }
 *
 * Legacy format (flat object keyed by note id) is still read transparently:
 * all ancestors of `note.folder` are derived without touching the notes.
 * Folder paths are derived at read time from both explicit folders and note
 * folders, so empty folders survive reloads/exports while notes keep their
 * existing ids, content and source fields.
 *
 * Consistency: notes and folders are written together in ONE localStorage
 * value. Before replacing it we write the new snapshot to a write-ahead
 * journal key. localStorage.setItem() is synchronous, but if a write is ever
 * interrupted or the primary value is corrupted, the journal is recovered on
 * the next read. This is recovery, not a multi-key atomic transaction.
 */

const VAULT_KEY = 'obsidian_notes_vault'
const JOURNAL_KEY = 'obsidian_notes_vault_journal'
const SETTINGS_KEY = 'obsidian_notes_settings'
const RECENT_KEY = 'obsidian_notes_recent_projects'
const TREE_STATE_KEY = 'obsidian_notes_tree_state'

export const VAULT_FORMAT_VERSION = 2

// ---- low-level helpers ----------------------------------------------------

function isQuotaError(error) {
  return !!error && (
    error.name === 'QuotaExceededError' ||
    error.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    error.code === 22 || error.code === 1014 ||
    /quota|exceeded|превышена квота|недостаточно места/i.test(String(error.message || ''))
  )
}

function storageError(error, action = 'сохранить') {
  if (isQuotaError(error)) {
    const wrapped = new Error('Не удалось ' + action + ' хранилище: недостаточно места в localStorage. Изменения не записаны.')
    wrapped.code = 'QUOTA_EXCEEDED'
    wrapped.cause = error
    return wrapped
  }
  const wrapped = new Error('Не удалось ' + action + ' хранилище: ' + (error?.message || error) + '. Изменения не записаны.')
  wrapped.code = error?.code || 'STORAGE_ERROR'
  wrapped.cause = error
  return wrapped
}

/** Folder path ancestors including the folder itself (without root). */
function folderChain(folder) {
  const parts = String(folder || '').split('/').filter(Boolean)
  const out = []
  let acc = ''
  for (const part of parts) {
    acc = acc ? acc + '/' + part : part
    out.push(acc)
  }
  return out
}

function normalizeFolderList(list) {
  const out = new Set()
  if (!Array.isArray(list)) return []
  for (const raw of list) {
    if (typeof raw !== 'string' || !raw) continue
    try {
      assertValidPath(raw, { allowRoot: false })
    } catch { continue }
    out.add(raw)
  }
  return [...out].sort()
}

/** Decode a raw value into an internal snapshot. Returns null if empty/invalid. */
function decodeSnapshot(raw) {
  if (raw == null || raw === '') return null
  let parsed
  try { parsed = JSON.parse(raw) } catch { return { corrupted: true } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { corrupted: true }
  if (parsed.version === VAULT_FORMAT_VERSION) {
    if (!parsed.notes || typeof parsed.notes !== 'object' || Array.isArray(parsed.notes)) return { corrupted: true }
    return {
      version: VAULT_FORMAT_VERSION,
      notes: parsed.notes,
      folders: normalizeFolderList(parsed.folders),
      revision: Number.isFinite(Number(parsed.revision)) ? Number(parsed.revision) : 0,
      updatedAt: parsed.updatedAt || null,
    }
  }
  if (parsed.version !== undefined && parsed.version !== 1) {
    return { corrupted: true }
  }
  // Legacy flat vault: { noteId: note, ... }.
  const notes = {}
  for (const [id, value] of Object.entries(parsed)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      notes[id] = { ...value, id: value.id || id }
    }
  }
  return {
    version: VAULT_FORMAT_VERSION,
    notes,
    folders: [],
    revision: 0,
    updatedAt: null,
    migrated: true,
  }
}

function readState() {
  const raw = profileStorage.getItem(VAULT_KEY)
  const rawJournal = profileStorage.getItem(JOURNAL_KEY)
  const primary = decodeSnapshot(raw)
  const journal = decodeSnapshot(rawJournal)

  if (journal && !journal.corrupted) {
    if (!primary || primary.corrupted || journal.revision > primary.revision) {
      // Recovery: prefer the newer write-ahead journal and try to finish the
      // interrupted commit. Even if rewriting primary fails (e.g. quota), use
      // the recovered snapshot for this session instead of losing data.
      try {
        profileStorage.setItem(VAULT_KEY, rawJournal)
        profileStorage.removeItem(JOURNAL_KEY)
      } catch { /* keep journal for next recovery attempt */ }
      return journal
    }
    // Primary already contains an equal or newer revision: stale journal.
    try { profileStorage.removeItem(JOURNAL_KEY) } catch {}
  } else if (journal?.corrupted && primary && !primary.corrupted) {
    try { profileStorage.removeItem(JOURNAL_KEY) } catch {}
  }

  if (primary && !primary.corrupted) return primary
  if (primary?.corrupted) {
    throw new TreeError('Файл хранилища повреждён; данные не загружены. Проверьте резервную копию.', 'CORRUPTED_VAULT')
  }
  return { version: VAULT_FORMAT_VERSION, notes: {}, folders: [], revision: 0, updatedAt: null }
}

function persistState(state, action = 'сохранить') {
  const envelope = {
    version: VAULT_FORMAT_VERSION,
    revision: (state.revision || 0) + 1,
    updatedAt: new Date().toISOString(),
    notes: state.notes,
    folders: normalizeFolderList(state.folders),
  }
  const serialized = JSON.stringify(envelope)

  // Write-ahead journal first. On very tight quota the duplicate may not fit;
  // then we still attempt the direct single-key write below.
  let journalWritten = false
  try {
    profileStorage.setItem(JOURNAL_KEY, serialized)
    journalWritten = true
  } catch (error) {
    if (!isQuotaError(error)) throw storageError(error, action)
  }

  try {
    profileStorage.setItem(VAULT_KEY, serialized)
  } catch (error) {
    if (journalWritten) {
      try { profileStorage.removeItem(JOURNAL_KEY) } catch {}
    }
    throw storageError(error, action)
  }

  if (journalWritten) {
    try { profileStorage.removeItem(JOURNAL_KEY) } catch {}
  }
  return { ...envelope, revision: envelope.revision }
}

// ---- settings -------------------------------------------------------------

export function getSettings() {
  try { return JSON.parse(profileStorage.getItem(SETTINGS_KEY) || '{}') }
  catch { return {} }
}

export function saveSettings(settings) {
  profileStorage.setItem(SETTINGS_KEY, JSON.stringify(rememberAccounts(settings, getSettings())))
}

// ---- notes ----------------------------------------------------------------

export function getAllNotes() {
  try {
    return Object.values(readState().notes).sort((a, b) => (b.modified || 0) - (a.modified || 0))
  } catch { return [] }
}

export function getNote(id) {
  try {
    return readState().notes[id] || null
  } catch { return null }
}

export function saveNote(note) {
  const state = readState()
  note.modified = Date.now()
  state.notes[note.id] = { ...note }
  persistState(state)
  return note
}

export function deleteNote(id) {
  const state = readState()
  if (!(id in state.notes)) return
  delete state.notes[id]
  persistState(state)
}

export function createNote(name, content = '', encrypted = false, folder = '') {
  const cleanFolder = folder || ''
  if (cleanFolder) assertValidPath(cleanFolder, { allowRoot: false })
  const state = readState()
  const id = 'note_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)
  const note = {
    id, name: name || 'Untitled', content, encrypted,
    folder: cleanFolder, format: 'md', source: 'local',
    created: Date.now(), modified: Date.now(),
  }
  state.notes[id] = note
  // A folder that receives a note exists implicitly; keep explicit folders
  // only for empty/created folders so deleting the note does not leave stale
  // auto-created folders behind unless the user created them explicitly.
  persistState(state)
  return { ...note }
}

/** Explicit folder list (created folders, including empty ones; no note-derived folders). */
export function listExplicitFolders() {
  try { return [...readState().folders] } catch { return [] }
}

/** Union-merge explicit folders (e.g. from SSH sync); creates missing ancestors. */
export function mergeExplicitFolders(folderPaths) {
  const incoming = normalizeFolderList(folderPaths)
  const state = readState()
  const before = new Set(state.folders)
  const merged = new Set(state.folders)
  for (const folder of incoming) {
    for (const part of folderChain(folder)) merged.add(part)
  }
  const next = normalizeFolderList([...merged])
  const added = next.filter(folder => !before.has(folder)).length
  if (!added && next.length === state.folders.length) return { added: 0, folders: [...state.folders] }
  state.folders = next
  persistState(state)
  return { added, folders: [...next] }
}

/** All effective folders: explicit empty folders + note folders + ancestors. */
export function listFolders() {
  try {
    const state = readState()
    return collectFolders(state.notes, state.folders)
  } catch { return [] }
}

function collectFolders(notes, explicit) {
  const set = new Set()
  for (const folder of explicit || []) {
    for (const part of folderChain(folder)) set.add(part)
  }
  for (const note of Object.values(notes || {})) {
    for (const part of folderChain(note.folder)) set.add(part)
  }
  return [...set].sort((a, b) => a.localeCompare(b))
}

/** Find a note by name within a folder (used for wiki-link resolution). */
export function findNoteByName(name, folder = '') {
  const notes = getAllNotes()
  return notes.find(n =>
    n.name.toLowerCase() === String(name).toLowerCase() &&
    (n.folder || '') === folder
  )
}

/** Find a note by its YouGile source ids (used to dedupe on import/sync). */
export function findByYouGileSource(projectId, taskId) {
  const notes = getAllNotes()
  return notes.find(n =>
    n.source === 'yougile' &&
    n.sourceProjectId === projectId &&
    n.sourceTaskId === taskId
  )
}

// ---- explicit folder operations ------------------------------------------

function validateFolderPath(path) {
  assertValidPath(path, { allowRoot: false })
  for (const segment of path.split('/')) {
    assertValidName(segment, { platform: 'windows' })
  }
  return path
}

function effectiveFolders(state) {
  return collectFolders(state.notes, state.folders)
}

function addExplicitFolder(state, path) {
  for (const part of folderChain(path)) {
    if (!state.folders.includes(part)) state.folders.push(part)
  }
  state.folders = normalizeFolderList(state.folders)
}

/** Create an explicit folder (ancestors are created implicitly as folders too). */
export function createFolder(folderPath) {
  validateFolderPath(folderPath)
  const state = readState()
  const all = effectiveFolders(state)
  const lower = folderPath.toLowerCase()
  if (all.some(f => f.toLowerCase() === lower)) {
    throw new TreeError(`Папка уже существует: «${folderPath}».`, 'ALREADY_EXISTS', { path: folderPath })
  }
  addExplicitFolder(state, folderPath)
  persistState(state)
  return folderPath
}

export const ensureFolder = createFolder

/** Rename or move a folder and all descendants (notes keep id/content/source). */
export function moveFolder(from, to) {
  validateFolderPath(from)
  validateFolderPath(to)
  if (from === to) throw new TreeError('Новое имя совпадает со старым.', 'INVALID_MOVE')
  const state = readState()
  const all = effectiveFolders(state)
  const allLower = new Map(all.map(f => [f.toLowerCase(), f]))
  if (!allLower.has(from.toLowerCase())) {
    throw new TreeError(`Папка не найдена: «${from}».`, 'NOT_FOUND', { path: from })
  }
  const canonicalFrom = allLower.get(from.toLowerCase())
  const destLower = to.toLowerCase()
  if (isDescendant(destLower, canonicalFrom.toLowerCase())) {
    throw new TreeError(`Нельзя перенести папку «${canonicalFrom}» внутрь её подпапки «${to}».`, 'MOVE_INTO_SELF')
  }
  if (allLower.has(destLower)) {
    throw new TreeError(`Папка уже существует: «${to}».`, 'ALREADY_EXISTS', { path: to })
  }
  const parent = dirname(to)
  if (parent && !allLower.has(parent.toLowerCase())) {
    throw new TreeError(`Родительская папка не найдена: «${parent}».`, 'NOT_FOUND', { path: parent })
  }
  // Guard note name collisions in the destination subtree (case-insensitive).
  const movedNotes = []
  const untouched = []
  const fromLower = canonicalFrom.toLowerCase()
  const remap = p => {
    const lower = String(p || '').toLowerCase()
    if (lower === fromLower || lower.startsWith(fromLower + '/')) {
      return to + String(p || '').slice(canonicalFrom.length)
    }
    return p
  }
  for (const note of Object.values(state.notes)) {
    if (remap(note.folder || '') !== (note.folder || '')) movedNotes.push(note)
    else untouched.push(note)
  }
  const existingKeys = new Map()
  for (const note of untouched) {
    existingKeys.set((note.folder || '').toLowerCase() + '/' + String(note.name || '').toLowerCase(), note)
  }
  for (const note of movedNotes) {
    const newFolder = remap(note.folder || '')
    const key = newFolder.toLowerCase() + '/' + String(note.name || '').toLowerCase()
    if (existingKeys.has(key)) {
      throw new TreeError(`В папке назначения уже есть заметка «${note.name}».`, 'ALREADY_EXISTS', { path: newFolder + '/' + note.name })
    }
    existingKeys.set(key, note)
  }
  // Update explicit folders.
  const nextFolders = []
  for (const folder of state.folders) {
    nextFolders.push(remap(folder))
  }
  state.folders = normalizeFolderList(nextFolders)
  // Notes now derive the destination folder implicitly; make sure explicit
  // empty folders moved with it stay explicit (handled above in nextFolders).
  addExplicitFolder(state, to)
  for (const note of movedNotes) {
    const newFolder = remap(note.folder || '')
    state.notes[note.id] = { ...note, folder: newFolder }
  }
  persistState(state)
  return { from: canonicalFrom, to, movedNotes: movedNotes.length }
}

export function renameFolder(from, to) {
  return moveFolder(from, to)
}

/**
 * Move/rename a vault note between folders. Keeps id, content and source
 * fields; rejects destination collisions without overwriting.
 */
export function moveNote(id, { folder, name } = {}) {
  const state = readState()
  const note = state.notes[id]
  if (!note) throw new TreeError(`Заметка не найдена: «${id}».`, 'NOT_FOUND')
  const nextFolder = folder === undefined ? (note.folder || '') : (folder || '')
  const nextName = name === undefined ? note.name : name
  if (nextFolder) {
    validateFolderPath(nextFolder)
    if (!effectiveFolders(state).some(f => f.toLowerCase() === nextFolder.toLowerCase())) {
      throw new TreeError(`Папка назначения не найдена: «${nextFolder}».`, 'NOT_FOUND', { path: nextFolder })
    }
  }
  if (typeof nextName !== 'string' || !nextName.trim()) {
    throw new TreeError('Имя заметки не может быть пустым.', 'INVALID_NAME')
  }
  assertValidName(nextName, { platform: 'windows' })
  if (nextFolder === (note.folder || '') && nextName === note.name) return { ...note }
  for (const other of Object.values(state.notes)) {
    if (other.id === id) continue
    if ((other.folder || '').toLowerCase() === nextFolder.toLowerCase() &&
        String(other.name || '').toLowerCase() === nextName.toLowerCase()) {
      throw new TreeError(`Заметка с именем «${nextName}» уже существует в папке «${nextFolder || 'корень'}».`, 'ALREADY_EXISTS', { path: nextFolder ? nextFolder + '/' + nextName : nextName })
    }
  }
  const updated = { ...note, folder: nextFolder, name: nextName }
  state.notes[id] = updated
  persistState(state)
  return { ...updated }
}

export function renameNote(id, newName) {
  return moveNote(id, { name: newName })
}

/**
 * Delete a folder. Non-empty folders require `recursive: true` explicitly
 * (the UI asks for confirmation and shows the content warning).
 */
export function deleteFolder(folderPath, { recursive = false } = {}) {
  validateFolderPath(folderPath)
  const state = readState()
  const all = effectiveFolders(state)
  const match = all.find(f => f.toLowerCase() === folderPath.toLowerCase())
  if (!match) throw new TreeError(`Папка не найдена: «${folderPath}».`, 'NOT_FOUND')
  const noteIds = Object.values(state.notes)
    .filter(n => isSameOrDescendant(n.folder || '', match))
    .map(n => n.id)
  const subfolders = all.filter(f => f !== match && isDescendant(f, match))
  if ((noteIds.length || subfolders.length) && !recursive) {
    throw new TreeError(
      `Папка «${match}» не пуста (${noteIds.length} заметок, ${subfolders.length} подпапок). Удаление требует подтверждения.`,
      'NOT_EMPTY',
      { path: match, notes: noteIds.length, folders: subfolders.length + 1 },
    )
  }
  for (const id of noteIds) delete state.notes[id]
  state.folders = normalizeFolderList(state.folders.filter(f => !isSameOrDescendant(f, match)))
  persistState(state)
  return { path: match, removedNotes: noteIds.length, removedFolders: subfolders.length + 1 }
}

/** Number of entries directly/recursively inside a folder (for confirmation UI). */
export function folderStats(folderPath) {
  const all = listFolders()
  const match = all.find(f => f.toLowerCase() === String(folderPath).toLowerCase())
  if (!match) return { exists: false, notes: 0, subfolders: 0, empty: true }
  const state = readState()
  const notes = Object.values(state.notes).filter(n => isSameOrDescendant(n.folder || '', match)).length
  const subfolders = all.filter(f => isDescendant(f, match)).length
  return { exists: true, path: match, notes, subfolders, empty: notes === 0 && subfolders === 0 }
}

// ---- export / import ------------------------------------------------------

/**
 * Versioned vault export used by backups. Emits format version 2 with explicit
 * folder list (including empty folders). `importVault` also reads the old flat
 * note-map format.
 */
export function exportVault() {
  const state = readState()
  return JSON.stringify({
    version: VAULT_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    notes: state.notes,
    folders: collectFolders(state.notes, state.folders),
  })
}

function parseIncomingVault(jsonStr) {
  if (typeof jsonStr !== 'string') {
    if (jsonStr && typeof jsonStr === 'object') return parseIncomingVaultObject(jsonStr)
    throw new TreeError('Файл хранилища должен быть JSON.', 'INVALID_FORMAT')
  }
  let parsed
  try { parsed = JSON.parse(jsonStr) } catch (e) { throw new TreeError('Некорректный JSON хранилища: ' + e.message, 'INVALID_FORMAT') }
  return parseIncomingVaultObject(parsed)
}

function parseIncomingVaultObject(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TreeError('Некорректный формат хранилища.', 'INVALID_FORMAT')
  }
  if (parsed.version === VAULT_FORMAT_VERSION) {
    if (!parsed.notes || typeof parsed.notes !== 'object' || Array.isArray(parsed.notes)) {
      throw new TreeError('В экспорте отсутствует объект заметок.', 'INVALID_FORMAT')
    }
    return { notes: parsed.notes, folders: normalizeFolderList(parsed.folders) }
  }
  if (parsed.version !== undefined && parsed.version !== 1) {
    throw new TreeError('Неподдерживаемая версия формата хранилища: ' + parsed.version, 'UNSUPPORTED_VERSION')
  }
  // Legacy flat note map (version 1 had no version field).
  const notes = {}
  for (const [id, value] of Object.entries(parsed)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      notes[value.id || id] = { ...value, id: value.id || id }
    }
  }
  return { notes, folders: [] }
}

export function summarizeVaultExport(jsonStr) {
  const incoming = parseIncomingVault(jsonStr)
  const folderSet = new Set(incoming.folders)
  for (const note of Object.values(incoming.notes)) {
    for (const part of folderChain(note.folder)) folderSet.add(part)
  }
  return { version: VAULT_FORMAT_VERSION, notes: Object.keys(incoming.notes).length, folders: folderSet.size }
}

/**
 * Merge a vault export into the current profile. Notes with colliding ids are
 * replaced by incoming ones; all other notes are kept. Folder lists are merged
 * (union), including empty folders from new-format exports; old exports derive
 * ancestors from note.folder.
 */
export function importVault(jsonStr) {
  const incoming = parseIncomingVault(jsonStr)
  const state = readState()
  for (const [id, note] of Object.entries(incoming.notes)) {
    state.notes[id] = { ...note, id: note.id || id }
  }
  const mergedFolders = new Set(state.folders)
  for (const folder of incoming.folders) mergedFolders.add(folder)
  for (const note of Object.values(incoming.notes)) {
    for (const part of folderChain(note.folder)) mergedFolders.add(part)
  }
  state.folders = normalizeFolderList([...mergedFolders])
  persistState(state, 'импортировать')
  return {
    notes: Object.keys(incoming.notes).length,
    folders: collectFolders(state.notes, state.folders).length,
  }
}

// ---- settings export / import --------------------------------------------

/** Just the settings object as a pretty-printed JSON string. */
export function exportSettings() {
  return JSON.stringify(getSettings(), null, 2)
}

/** Replace the current settings with the parsed contents of `jsonStr`. */
export function importSettings(jsonStr) {
  const parsed = JSON.parse(jsonStr)
  if (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null) {
    throw new Error('Settings file must be a JSON object')
  }
  saveSettings(parsed)
  return parsed
}

/**
 * A full bundle (version 2): settings + versioned vault snapshot (notes and
 * explicit folders) + recent-projects list.
 */
export function exportBundle() {
  const state = readState()
  return JSON.stringify({
    version: VAULT_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    settings: JSON.parse(profileStorage.getItem(SETTINGS_KEY) || '{}'),
    vault: {
      version: VAULT_FORMAT_VERSION,
      notes: state.notes,
      folders: collectFolders(state.notes, state.folders),
    },
    recentProjects: JSON.parse(profileStorage.getItem(RECENT_KEY) || '[]'),
  }, null, 2)
}

/** Restore a bundle produced by exportBundle() (old version 1 also supported). */
export function importBundle(jsonStr) {
  const parsed = JSON.parse(jsonStr)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid bundle')
  if (parsed.version !== undefined && ![1, VAULT_FORMAT_VERSION].includes(parsed.version)) {
    throw new TreeError('Неподдерживаемая версия резервной копии: ' + parsed.version, 'UNSUPPORTED_VERSION')
  }
  let incoming = null
  if (parsed.vault && typeof parsed.vault === 'object') {
    incoming = parseIncomingVaultObject(parsed.vault)
  } else if (Array.isArray(parsed.notes)) {
    incoming = { notes: Object.fromEntries(parsed.notes.filter(n => n?.id).map(n => [n.id, n])), folders: [] }
  }
  if (parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
    profileStorage.setItem(SETTINGS_KEY, JSON.stringify(parsed.settings))
  }
  if (incoming) {
    const state = readState()
    state.notes = incoming.notes
    state.folders = normalizeFolderList(incoming.folders)
    persistState(state, 'восстановить')
  }
  if (Array.isArray(parsed.recentProjects)) {
    profileStorage.setItem(RECENT_KEY, JSON.stringify(parsed.recentProjects))
  }
  return parsed
}

// ---- tree UI state (scoped per profile already by profileStorage key) ----

export function getTreeState(storageKey) {
  try {
    const all = JSON.parse(profileStorage.getItem(TREE_STATE_KEY) || '{}')
    const entry = all[storageKey]
    return {
      expanded: Array.isArray(entry?.expanded) ? entry.expanded : [],
      selectedFolder: typeof entry?.selectedFolder === 'string' ? entry.selectedFolder : '',
    }
  } catch { return { expanded: [], selectedFolder: '' } }
}

export function saveTreeState(storageKey, { expanded, selectedFolder }) {
  try {
    const all = JSON.parse(profileStorage.getItem(TREE_STATE_KEY) || '{}')
    all[storageKey] = {
      expanded: [...new Set(expanded || [])],
      selectedFolder: selectedFolder || '',
    }
    profileStorage.setItem(TREE_STATE_KEY, JSON.stringify(all))
  } catch { /* UI state is non-critical; ignore storage errors/quota */ }
}

// ---- virtual tree view + batch move application for the internal vault ----

function noteExtension(note) {
  if (typeof note?.ext === 'string' && /^\.(md|markdown|html)$/i.test(note.ext)) return note.ext.toLowerCase()
  return note?.format === 'html' ? '.html' : '.md'
}

/** Virtual path of a vault note (used by the shared tree/move planner). */
export function vaultNotePath(note) {
  const base = String(note?.name || 'Untitled') + noteExtension(note)
  return note?.folder ? note.folder + '/' + base : base
}

/**
 * Listing for the internal vault that mirrors the project adapter contract:
 * explicit/derived folders including empty ones, notes with ids and note
 * contents for link rewriting.
 */
export function listVaultTree() {
  const state = readState()
  const folders = effectiveFolders(state)
  const entries = folders.map(folder => ({
    path: folder, name: basename(folder), kind: 'directory',
  }))
  const notes = []
  for (const note of Object.values(state.notes)) {
    const path = vaultNotePath(note)
    const name = basename(path)
    entries.push({ path, name, kind: 'note', id: note.id, modified: note.modified || 0 })
    notes.push({
      id: note.id, path,
      content: note.content || '',
      encrypted: !!note.encrypted,
      locked: !!note.encrypted,
      format: note.format || 'md',
    })
  }
  entries.sort((a, b) => a.path.localeCompare(b.path))
  return { entries, notes }
}

function notePathCaseInsensitive(state, targetPath) {
  const lower = String(targetPath || '').toLowerCase()
  for (const note of Object.values(state.notes)) {
    if (vaultNotePath(note).toLowerCase() === lower) return note
  }
  return null
}

function applyFolderMoveInState(state, reqFrom, reqTo) {
  const all = effectiveFolders(state)
  const allLower = new Map(all.map(f => [f.toLowerCase(), f]))
  const canonicalFrom = allLower.get(reqFrom.toLowerCase())
  if (!canonicalFrom) throw new TreeError(`Папка не найдена: «${reqFrom}».`, 'NOT_FOUND', { path: reqFrom })
  const to = reqTo
  const destLower = to.toLowerCase()
  if (isDescendant(destLower, canonicalFrom.toLowerCase())) {
    throw new TreeError(`Нельзя перенести папку «${canonicalFrom}» внутрь её подпапки «${to}».`, 'MOVE_INTO_SELF')
  }
  if (canonicalFrom.toLowerCase() === destLower) return
  if (allLower.has(destLower)) {
    throw new TreeError(`Папка уже существует: «${to}».`, 'ALREADY_EXISTS', { path: to })
  }
  const parent = dirname(to)
  if (parent && !allLower.has(parent.toLowerCase())) {
    throw new TreeError(`Родительская папка не найдена: «${parent}».`, 'NOT_FOUND', { path: parent })
  }
  const fromLower = canonicalFrom.toLowerCase()
  const remap = p => {
    const lower = String(p || '').toLowerCase()
    if (lower === fromLower || lower.startsWith(fromLower + '/')) {
      return to + String(p || '').slice(canonicalFrom.length)
    }
    return p
  }
  const movedNotes = Object.values(state.notes).filter(n => remap(n.folder || '') !== (n.folder || ''))
  const movedSet = new Set(movedNotes.map(n => n.id))
  const existing = new Map()
  for (const note of Object.values(state.notes)) {
    if (movedSet.has(note.id)) continue
    existing.set((note.folder || '').toLowerCase() + '/' + String(note.name || '').toLowerCase(), note)
  }
  for (const note of movedNotes) {
    const newFolder = remap(note.folder || '')
    const key = newFolder.toLowerCase() + '/' + String(note.name || '').toLowerCase()
    if (existing.has(key)) {
      throw new TreeError(`В папке назначения уже есть заметка «${note.name}».`, 'ALREADY_EXISTS', { path: newFolder + '/' + note.name })
    }
    existing.set(key, note)
  }
  state.folders = normalizeFolderList(state.folders.map(remap).concat(folderChain(to)))
  for (const note of movedNotes) {
    state.notes[note.id] = { ...note, folder: remap(note.folder || '') }
  }
}

function applyNoteMoveInState(state, from, to) {
  const note = notePathCaseInsensitive(state, from)
  if (!note) throw new TreeError(`Заметка не найдена: «${from}».`, 'NOT_FOUND', { path: from })
  const destLower = to.toLowerCase()
  if (vaultNotePath(note).toLowerCase() === destLower) return
  const folder = dirname(to)
  if (folder) {
    const exists = effectiveFolders(state).some(f => f.toLowerCase() === folder.toLowerCase())
    if (!exists) throw new TreeError(`Папка назначения не найдена: «${folder}».`, 'NOT_FOUND', { path: folder })
  }
  const base = basename(to)
  const match = /^(.*?)(\.(md|markdown|html))$/i.exec(base)
  const name = match ? match[1] : base
  if (!name) throw new TreeError('Имя заметки не может быть пустым.', 'INVALID_NAME')
  validateFolderPath((folder ? folder + '/' : '') + name)
  for (const other of Object.values(state.notes)) {
    if (other.id === note.id) continue
    if ((other.folder || '').toLowerCase() === folder.toLowerCase() &&
        String(other.name || '').toLowerCase() === name.toLowerCase()) {
      throw new TreeError(`Заметка с именем «${name}» уже существует в папке «${folder || 'корень'}».`, 'ALREADY_EXISTS', { path: to })
    }
  }
  state.notes[note.id] = {
    ...note,
    folder,
    name,
    ext: match ? '.' + match[3].toLowerCase() : noteExtension(note),
  }
}

/**
 * Apply a move plan produced by fileMoves.planMoves to the internal vault in
 * one snapshot write. Folder moves update all descendants while preserving
 * note ids, contents, source fields and extensions; note moves and link
 * rewrites are applied together before persisting.
 */
export function applyVaultMovePlan(plan) {
  if (!plan || !Array.isArray(plan.moves) || !plan.moves.length) return
  const state = readState()
  const idByOldPath = new Map()
  for (const note of Object.values(state.notes)) {
    idByOldPath.set(vaultNotePath(note).toLowerCase(), note.id)
  }
  for (const move of plan.moves) {
    const folders = effectiveFolders(state)
    if (folders.some(f => f.toLowerCase() === move.from.toLowerCase())) {
      applyFolderMoveInState(state, move.from, move.to)
    } else {
      applyNoteMoveInState(state, move.from, move.to)
    }
  }
  for (const update of plan.updates || []) {
    const id = idByOldPath.get(String(update.oldPath || '').toLowerCase())
    if (!id || !state.notes[id]) continue
    // Never rewrite content of encrypted notes unless the caller explicitly
    // flagged the note as unlocked (the planner leaves locked notes out).
    if (state.notes[id].encrypted && !(plan.unlockedIds || []).includes(id)) continue
    state.notes[id] = { ...state.notes[id], content: update.content, modified: Date.now() }
  }
  persistState(state, 'переместить')
}

// ---- capability descriptor (internal vault) ------------------------------

export function getVaultCapabilities() {
  return defaultCapabilities({
    copy: false,
    caseSensitive: false,
    moveAtomic: true,
    copyAtomic: false,
    notes: {
      copy: 'Копирование заметок/папок внутри локального хранилища не поддерживается в этой версии.',
      rename: 'Переименование заметки меняет её отображаемое имя, id и ссылки по id сохраняются.',
    },
    limitations: [
      { key: 'copy', text: 'Копирование выполняется только в файловых проектах.' },
      { key: 'caseSensitive', text: 'Имена сравниваются без учёта регистра.' },
    ],
  })
}
