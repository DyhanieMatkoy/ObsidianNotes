/**
 * Pure sync engine for YouGile two-way sync.
 *
 * Extracted from SyncDialog.vue so the conflict-resolution logic can be tested
 * without a DOM or a Vue runtime. Every function here is deterministic given
 * its inputs — no fetch, no localStorage, no side effects on notes.
 */

/**
 * Decide what to do for a single note given its local state, its mapped remote
 * task, and the last-synced hash.
 *
 * @returns {object} { action: 'skip'|'push'|'pull'|'conflict', newHash }
 *   - 'skip'     neither side changed since last sync
 *   - 'push'     local changed, remote unchanged -> upload local
 *   - 'pull'     remote changed, local unchanged  -> download remote
 *   - 'conflict' both changed                     -> caller decides policy
 */
export function decideSyncAction({ localHash, remoteHash, lastHash }) {
  const localChanged = localHash !== lastHash
  const remoteChanged = remoteHash !== lastHash

  if (!localChanged && !remoteChanged) return { action: 'skip' }
  if (localChanged && !remoteChanged) return { action: 'push', newHash: localHash }
  if (remoteChanged && !localChanged) return { action: 'pull', newHash: remoteHash }
  return { action: 'conflict', newHash: remoteHash } // default policy: remote wins
}

/**
 * Run a full sync plan over a set of notes. Pure: returns the plan, doesn't
 * touch the network. The caller executes the returned operations.
 *
 * @param {object}   args
 * @param {Note[]}   args.localNotes           notes from storage
 * @param {Task[]}   args.remoteTasks          tasks from YouGile
 * @param {Object}   args.taskMap              { noteId -> taskId }
 * @param {Object}   args.hashMap              { noteId -> lastSyncedHash }
 * @param {function} args.hash                 (text) -> hash string
 * @param {function} [args.conflictResolver]   optional (note, task) => 'remote'|'local'
 * @returns {object} { operations, summary, newTaskMap, newHashMap, importedNotes }
 */
export function buildSyncPlan({
  localNotes,
  remoteTasks,
  taskMap,
  hashMap,
  hash,
  conflictResolver,
}) {
  const operations = [] // { type, noteId?, taskId?, title?, description? }
  const newTaskMap = { ...taskMap }
  const newHashMap = { ...hashMap }
  const importedNotes = []
  const summary = { push: 0, pull: 0, create: 0, conflict: 0, skip: 0 }

  // 1. Walk local notes.
  for (const note of localNotes) {
    const localHash = hash(note.content)
    const taskId = newTaskMap[note.id]

    if (taskId) {
      const task = remoteTasks.find(t => t.id === taskId)
      if (!task) {
        // Mapped task vanished on remote -> recreate it.
        operations.push({ type: 'create', noteId: note.id, title: note.name, description: note.content })
        summary.create++
        continue
      }
      const decision = decideSyncAction({
        localHash,
        remoteHash: hash(task.description || ''),
        lastHash: newHashMap[note.id],
      })
      switch (decision.action) {
        case 'skip':
          summary.skip++
          break
        case 'push':
          operations.push({ type: 'update', taskId, title: note.name, description: note.content, noteId: note.id })
          newHashMap[note.id] = decision.newHash
          summary.push++
          break
        case 'pull':
          operations.push({ type: 'overwriteLocal', noteId: note.id, content: task.description })
          newHashMap[note.id] = decision.newHash
          summary.pull++
          break
        case 'conflict': {
          const policy = conflictResolver ? conflictResolver(note, task) : 'remote'
          if (policy === 'local') {
            operations.push({ type: 'update', taskId, title: note.name, description: note.content, noteId: note.id })
            newHashMap[note.id] = localHash
            summary.push++
          } else {
            operations.push({ type: 'overwriteLocal', noteId: note.id, content: task.description, conflict: true })
            newHashMap[note.id] = hash(task.description || '')
            summary.conflict++
          }
          break
        }
      }
    } else {
      // No mapping -> brand new note, create a task for it.
      operations.push({ type: 'create', noteId: note.id, title: note.name, description: note.content })
      summary.create++
    }
  }

  // 2. Import remote-only tasks (tasks with no mapped local note).
  const knownTaskIds = new Set(Object.values(newTaskMap))
  for (const task of remoteTasks) {
    if (knownTaskIds.has(task.id)) continue
    importedNotes.push({
      id: 'imported_' + task.id,
      name: task.title || 'Untitled',
      content: task.description || '',
    })
    summary.pull++
  }

  return { operations, summary, newTaskMap, newHashMap, importedNotes }
}

/**
 * Apply imported notes + the local side of operations to a notes array.
 * Returns a new array; does not mutate the input. Useful for tests and for
 * committing a plan to storage after the network calls succeed.
 */
export function applyPlanToLocalNotes(notes, plan) {
  const result = notes.map(n => ({ ...n }))
  for (const op of plan.operations) {
    if (op.type === 'overwriteLocal') {
      const idx = result.findIndex(n => n.id === op.noteId)
      if (idx >= 0) result[idx].content = op.content
    }
  }
  return result.concat(plan.importedNotes.map(n => ({ ...n, created: Date.now(), modified: Date.now() })))
}
