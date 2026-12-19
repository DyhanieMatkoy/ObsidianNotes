import { applyMove } from './tree.js'

export const PROJECT_SYNC_FILE = '.obsidian-notes-yougile.json'

function isMissing(error) {
  return error?.name === 'NotFoundError' || error?.code === 'ENOENT' || error?.status === 404 || /(?:ENOENT|HTTP 404|not found)/i.test(error?.message || '')
}

export function isValidProjectSync(data) {
  return !!data && typeof data === 'object' && data.version === 1 &&
    typeof data.id === 'string' && !!data.id &&
    !!data.sync && typeof data.sync === 'object' && !Array.isArray(data.sync) &&
    !!data.imports && typeof data.imports === 'object' && !Array.isArray(data.imports)
}

/** Project metadata contains no credentials. Never replace unreadable or invalid metadata. */
export async function loadProjectSync(adapter, legacy = {}) {
  let raw
  try { raw = await adapter.readFile(PROJECT_SYNC_FILE) }
  catch (error) {
    if (!isMissing(error)) throw error
    const data = {
      version: 1,
      id: crypto.randomUUID(),
      containerTitle: legacy.containerTitle || '',
      sync: legacy.sync || {},
      imports: legacy.imports || {},
    }
    await saveProjectSync(adapter, data)
    return data
  }
  const data = JSON.parse(raw)
  if (!isValidProjectSync(data)) {
    throw new Error('Invalid YouGile project metadata; sync stopped.')
  }
  return data
}

export async function saveProjectSync(adapter, data) {
  await adapter.writeFile(PROJECT_SYNC_FILE, JSON.stringify(data, null, 2) + '\n')
}

/**
 * Import mapping entry for a task. Source ids are stored alongside the local
 * path so project-mode imports preserve the same identity fields as vault
 * notes (`sourceProjectId`, `sourceColumnId`, `sourceTaskId`).
 */
export function makeImportEntry({ projectId, columnId, taskId, path, hash, previous = null }) {
  const base = previous && typeof previous === 'object' ? { ...previous } : {}
  return {
    ...base,
    path,
    hash,
    sourceProjectId: projectId,
    sourceColumnId: columnId || '',
    sourceTaskId: taskId,
  }
}

/** Remap path-keyed sync state and import mappings after local file moves. */
export function remapProjectSyncPaths(metadata, moves) {
  if (!metadata || !Array.isArray(moves) || !moves.length) return metadata
  const remap = path => path ? applyMove(String(path), moves) : path
  const sync = metadata.sync || {}
  const ygTaskMap = {}
  for (const [noteId, taskId] of Object.entries(sync.ygTaskMap || {})) {
    ygTaskMap[remap(noteId)] = taskId
  }
  const ygHashMap = {}
  for (const [noteId, hash] of Object.entries(sync.ygHashMap || {})) {
    ygHashMap[remap(noteId)] = hash
  }
  const imports = {}
  for (const [key, entry] of Object.entries(metadata.imports || {})) {
    imports[key] = entry && typeof entry === 'object'
      ? { ...entry, path: remap(entry.path) }
      : entry
  }
  return {
    ...metadata,
    sync: { ...sync, ygTaskMap, ygHashMap },
    imports,
  }
}

/**
 * Update the project's YouGile metadata after a successful file move. Missing
 * metadata is not created; unreadable/corrupt metadata is left untouched and
 * reported via `error` so the already-completed move is not misreported.
 */
export async function remapStoredProjectSyncPaths(adapter, moves) {
  if (!adapter || !Array.isArray(moves) || !moves.length) return { updated: false }
  let raw
  try { raw = await adapter.readFile(PROJECT_SYNC_FILE) }
  catch (error) {
    if (isMissing(error)) return { updated: false, missing: true }
    return { updated: false, error }
  }
  let data
  try { data = JSON.parse(raw) }
  catch (error) { return { updated: false, error: new Error('Invalid YouGile project metadata; sync stopped.') } }
  if (!isValidProjectSync(data)) {
    return { updated: false, error: new Error('Invalid YouGile project metadata; sync stopped.') }
  }
  const next = remapProjectSyncPaths(data, moves)
  await saveProjectSync(adapter, next)
  return { updated: true, metadata: next }
}

/**
 * Find the project file that corresponds to an import mapping.
 *
 * - `matched`: mapped path still exists → update in place.
 * - `relinked`: mapped path vanished (moved outside the app) but exactly one
 *   unclaimed note has content identical to the last imported hash → re-link
 *   the mapping to that note instead of creating a duplicate.
 * - `ambiguous`: several identical candidates → never guess.
 * - `missing`: no safe match → caller creates a new note.
 */
export async function resolveProjectImportTarget({ imports, importKey, notes, hashOf }) {
  const entry = imports?.[importKey]
  if (!entry || typeof entry !== 'object') return { status: 'new', existing: null, entry: null }
  const byPath = notes.find(note => note.id === entry.path)
  if (byPath) return { status: 'matched', existing: byPath, entry }
  if (!entry.hash || typeof hashOf !== 'function') return { status: 'missing', existing: null, entry }
  const claimed = new Set()
  for (const [key, other] of Object.entries(imports)) {
    if (key === importKey || !other?.path) continue
    if (notes.some(note => note.id === other.path)) claimed.add(other.path)
  }
  const candidates = []
  for (const note of notes) {
    if (claimed.has(note.id)) continue
    if (await hashOf(note.content || '') === entry.hash) candidates.push(note)
  }
  if (candidates.length === 1) {
    entry.path = candidates[0].id
    return { status: 'relinked', existing: candidates[0], entry }
  }
  if (candidates.length > 1) {
    return { status: 'ambiguous', existing: null, entry, candidates: candidates.map(note => note.id) }
  }
  return { status: 'missing', existing: null, entry }
}
