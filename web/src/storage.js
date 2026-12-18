import { rememberAccounts } from './accounts.js'
import { profileStorage } from './profiles.js'
/**
 * Vault storage — notes are stored in localStorage as a flat object.
 *
 * Note shape (v2):
 *   {
 *     id, name, content, encrypted,
 *     folder:        string   // "" = root, or a folder name (e.g. "YouGile/ProjectName")
 *     format:        'md' | 'html'   // markup mode
 *     source:        'local' | 'yougile'
 *     sourceProjectId, sourceColumnId, sourceTaskId  // when from YouGile
 *     created, modified,
 *   }
 *
 * The vault is fully exportable/importable as JSON.
 */

const VAULT_KEY = 'obsidian_notes_vault'
const SETTINGS_KEY = 'obsidian_notes_settings'

export function getSettings() {
  try { return JSON.parse(profileStorage.getItem(SETTINGS_KEY) || '{}') }
  catch { return {} }
}

export function saveSettings(settings) {
  profileStorage.setItem(SETTINGS_KEY, JSON.stringify(rememberAccounts(settings, getSettings())))
}

export function getAllNotes() {
  try {
    const raw = profileStorage.getItem(VAULT_KEY)
    const vault = raw ? JSON.parse(raw) : {}
    return Object.values(vault).sort((a, b) => (b.modified || 0) - (a.modified || 0))
  } catch { return [] }
}

export function getNote(id) {
  try {
    const vault = JSON.parse(profileStorage.getItem(VAULT_KEY) || '{}')
    return vault[id] || null
  } catch { return null }
}

export function saveNote(note) {
  const vault = JSON.parse(profileStorage.getItem(VAULT_KEY) || '{}')
  note.modified = Date.now()
  vault[note.id] = note
  profileStorage.setItem(VAULT_KEY, JSON.stringify(vault))
  return note
}

export function deleteNote(id) {
  const vault = JSON.parse(profileStorage.getItem(VAULT_KEY) || '{}')
  delete vault[id]
  profileStorage.setItem(VAULT_KEY, JSON.stringify(vault))
}

export function createNote(name, content = '', encrypted = false, folder = '') {
  const id = 'note_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8)
  const note = {
    id, name: name || 'Untitled', content, encrypted,
    folder, format: 'md', source: 'local',
    created: Date.now(), modified: Date.now(),
  }
  saveNote(note)
  return note
}

/** List all distinct folders used by notes (for the sidebar tree). */
export function listFolders() {
  const notes = getAllNotes()
  const set = new Set()
  for (const n of notes) {
    if (n.folder) set.add(n.folder)
  }
  return [...set].sort()
}

/** Find a note by name within a folder (used for wiki-link resolution). */
export function findNoteByName(name, folder = '') {
  const notes = getAllNotes()
  return notes.find(n =>
    n.name.toLowerCase() === name.toLowerCase() &&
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

/** Export the entire vault as a JSON string. */
export function exportVault() {
  return profileStorage.getItem(VAULT_KEY) || '{}'
}

/** Import a JSON vault string (merges). */
export function importVault(jsonStr) {
  const incoming = JSON.parse(jsonStr)
  const vault = JSON.parse(profileStorage.getItem(VAULT_KEY) || '{}')
  for (const [id, note] of Object.entries(incoming)) {
    vault[id] = note
  }
  profileStorage.setItem(VAULT_KEY, JSON.stringify(vault))
}

// ---- Settings export / import -------------------------------------------
// Two scopes:
//   · exportSettings()    → just the SETTINGS_KEY object (theme, view, tokens)
//   · exportBundle()      → settings + vault + recent projects, one file
//                            (the recent-projects list lives in its own key
//                            outside SETTINGS_KEY — see project.js).

const RECENT_KEY = 'obsidian_notes_recent_projects'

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
 * A full bundle: settings + vault + recent-projects list. Suitable for
 * moving everything to a new machine in one shot.
 */
export function exportBundle() {
  return JSON.stringify({
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: JSON.parse(profileStorage.getItem(SETTINGS_KEY) || '{}'),
    vault: JSON.parse(profileStorage.getItem(VAULT_KEY) || '{}'),
    recentProjects: JSON.parse(profileStorage.getItem(RECENT_KEY) || '[]'),
  }, null, 2)
}

/** Restore a bundle produced by exportBundle(). Replaces all three stores. */
export function importBundle(jsonStr) {
  const parsed = JSON.parse(jsonStr)
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid bundle')
  if (parsed.settings && typeof parsed.settings === 'object') {
    profileStorage.setItem(SETTINGS_KEY, JSON.stringify(parsed.settings))
  }
  if (parsed.vault && typeof parsed.vault === 'object') {
    profileStorage.setItem(VAULT_KEY, JSON.stringify(parsed.vault))
  }
  if (Array.isArray(parsed.recentProjects)) {
    profileStorage.setItem(RECENT_KEY, JSON.stringify(parsed.recentProjects))
  }
  return parsed
}
