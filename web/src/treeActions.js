import {
  listVaultTree, applyVaultMovePlan, getVaultCapabilities,
} from './storage.js'
import {
  listProjectEntries, getAdapter, getProjectCapabilities,
  writeProjectFile,
} from './project.js'
import { planMoves, executeMovePlan } from './fileMoves.js'
import { applyMove, requireCapability, TreeError, isExcludedFromNoteTree } from './tree.js'
import { loadWikiState, saveWikiState } from './wikiState.js'
import { remapStoredProjectSyncPaths } from './yougileProjectState.js'

/**
 * High-level move orchestration shared by App.vue and FileManager.vue.
 *
 * Guarantees:
 *  - sources/destinations/collisions/capabilities are checked before writes;
 *  - links in readable, unlocked notes are rewritten via fileMoves.planMoves;
 *  - ambiguous links are reported and left untouched;
 *  - adapters do not provide multi-file transactions: executeMovePlan does a
 *    best-effort rollback and reports remaining operations / rollback errors.
 */

export function planVaultMoves(moves, wiki = loadWikiState(), { noteOverrides = null, unlockedIds = [] } = {}) {
  const { entries, notes } = listVaultTree()
  const unlocked = new Set(unlockedIds || [])
  for (const note of notes) {
    if (noteOverrides && Object.prototype.hasOwnProperty.call(noteOverrides, note.id)) {
      note.content = noteOverrides[note.id]
      note.locked = false
      note.encrypted = false
      note.unlocked = true
    } else if (unlocked.has(note.id)) {
      note.locked = false
      note.encrypted = false
      note.unlocked = true
    }
  }
  const plan = planMoves({
    entries,
    moves,
    notes,
    wiki,
    caseSensitive: false,
    capabilities: getVaultCapabilities(),
  })
  plan.unlockedIds = [...unlocked]
  return plan
}

export function executeVaultMoves(plan, wiki) {
  applyVaultMovePlan(plan)
  if (plan.wikiChanged) saveWikiState(plan.wiki)
  return plan
}

export async function moveVaultEntries(moves, options = {}) {
  const wiki = loadWikiState()
  const plan = planVaultMoves(moves, wiki, options)
  executeVaultMoves(plan, wiki)
  return { plan, wiki, previousWiki: wiki }
}

export async function planProjectMoves(moves, { wiki = null, noteOverrides = null } = {}) {
  const adapter = getAdapter()
  if (!adapter) throw new TreeError('Проект не открыт.', 'NO_PROJECT')
  const capabilities = getProjectCapabilities() || adapter.capabilities
  requireCapability(capabilities, 'move', 'Перемещение')
  const entries = await listProjectEntries()
  const notes = []
  const hasWritableNotes = entries.some(e => e.kind === 'note' && !isExcludedFromNoteTree(e.path))
  if (hasWritableNotes) requireCapability(capabilities, 'write', 'Обновление ссылок в заметках')
  for (const entry of entries) {
    if (entry.kind !== 'note' || isExcludedFromNoteTree(entry.path)) continue
    let content
    let unlocked = false
    if (noteOverrides && Object.prototype.hasOwnProperty.call(noteOverrides, entry.path)) {
      content = noteOverrides[entry.path]
      unlocked = true
    } else {
      try {
        content = await adapter.readFile(entry.path)
      } catch (error) {
        throw new TreeError(
          `Не удалось прочитать заметку «${entry.path}» для безопасного обновления ссылок. Перемещение отменено: ${error.message || error}`,
          'READ_FAILED',
          { cause: error, path: entry.path },
        )
      }
    }
    notes.push({ path: entry.path, content, ...(unlocked ? { unlocked: true } : {}) })
  }
  const currentWiki = wiki || loadWikiState()
  const plan = planMoves({
    entries,
    moves,
    notes,
    wiki: currentWiki,
    caseSensitive: capabilities.caseSensitive !== false,
    capabilities,
  })
  return { plan, wiki: currentWiki, entries, adapter, capabilities }
}

export async function executeProjectMoves(plan, wiki, adapter = getAdapter()) {
  if (!adapter) throw new TreeError('Проект не открыт.', 'NO_PROJECT')
  const io = {
    move: (from, to) => adapter.move(from, to),
    write: (path, content) => adapter.writeFile
      ? adapter.writeFile(path, content)
      : adapter.write(path, content),
    saveWiki: saveWikiState,
  }
  if (typeof adapter.verifyMove === 'function') {
    io.verifyMove = (to, from) => adapter.verifyMove(to, from)
  }
  if (typeof adapter.readFile === 'function') {
    io.verifyWrite = async (path, content) => {
      const back = await adapter.readFile(path)
      if (back !== content) {
        throw new TreeError(`Проверка записи не удалась: содержимое «${path}» не совпадает.`, 'VERIFICATION_FAILED')
      }
    }
  }
  await executeMovePlan(plan, io, wiki)
  // Keep project YouGile mappings attached to the moved file paths so the
  // next sync/import updates the same note instead of creating a duplicate.
  try {
    const metadata = await remapStoredProjectSyncPaths(adapter, plan.moves)
    if (metadata?.error) plan.syncMetadataWarning = metadata.error.message
  } catch (error) {
    plan.syncMetadataWarning = error?.message || String(error)
  }
  return plan
}

export async function moveProjectEntries(moves, { wiki = null } = {}) {
  const prepared = await planProjectMoves(moves, { wiki })
  await executeProjectMoves(prepared.plan, prepared.wiki, prepared.adapter)
  return prepared
}

// ---- UI state remapping --------------------------------------------------

export function remapPath(path, moves) {
  return applyMove(path, moves || [])
}

export function remapExpandedFolders(expanded, moves) {
  const out = {}
  const list = moves || []
  for (const [path, open] of Object.entries(expanded || {})) {
    const next = applyMove(path, list)
    if (next) out[next] = open
  }
  return out
}

/**
 * Update open tab descriptors and the active-note path after a move plan.
 * `tabs` is mutated in place (or a new array is returned) preserving wiki /
 * dirty state and replacing path-keyed note ids where callers use path ids.
 */
export function remapTabs(tabs, moves, { convertPathId = false } = {}) {
  const list = moves || []
  return (tabs || []).map(tab => {
    const oldPath = tab.path || tab.id
    const newPath = applyMove(oldPath, list)
    const movedNote = newPath !== oldPath
    return {
      ...tab,
      path: newPath,
      id: convertPathId && movedNote ? newPath : tab.id,
    }
  })
}

/** Human-readable summary for ambiguous links / untouched locked notes. */
export function describePlanIssues(plan) {
  const lines = []
  for (const issue of plan?.ambiguousLinks || []) {
    lines.push(issue.message || `Неоднозначная ссылка «${issue.target}» в «${issue.origin || 'корень'}»: ${(issue.candidates || []).join(', ')}`)
  }
  for (const locked of plan?.lockedNotes || []) {
    lines.push(`Зашифрованная/заблокированная заметка «${locked.newPath || locked.path}» не изменялась.`)
  }
  if (plan?.syncMetadataWarning) {
    lines.push(`Не удалось обновить сопоставления YouGile после перемещения: ${plan.syncMetadataWarning}`)
  }
  return lines
}

export { writeProjectFile }
