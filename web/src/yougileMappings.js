/** Keep only associations whose local notes exist in this storage. */
export function pruneMissingMappings(notes, taskMap, hashMap) {
  const ids = new Set(notes.map(note => note.id))
  for (const id of Object.keys(taskMap)) {
    if (!ids.has(id)) { delete taskMap[id]; delete hashMap[id] }
  }
}

/**
 * Project-mode notes are identified by path, so moving a file outside the app
 * changes its id. Before pruning stale mappings, re-link a missing path to a
 * single unclaimed note whose content hash matches the last synced hash.
 * Ambiguous or modified files are left pruned (explicit limitation).
 */
export async function reconcileMovedProjectMappings(notes, taskMap, hashMap, hashOf) {
  const ids = new Set(notes.map(note => note.id))
  const claimed = new Set(Object.keys(taskMap).filter(id => ids.has(id)))
  const hashes = new Map()
  const hashNote = async note => {
    if (!hashes.has(note.id)) hashes.set(note.id, await hashOf(note.content || ''))
    return hashes.get(note.id)
  }
  const relinked = []
  for (const oldId of Object.keys(taskMap)) {
    if (ids.has(oldId)) continue
    const expected = hashMap[oldId]
    if (expected === undefined) continue
    const candidates = []
    for (const note of notes) {
      if (claimed.has(note.id)) continue
      if (await hashNote(note) === expected) candidates.push(note)
    }
    if (candidates.length !== 1) continue
    const nextId = candidates[0].id
    taskMap[nextId] = taskMap[oldId]
    if (expected !== undefined) hashMap[nextId] = expected
    delete taskMap[oldId]
    delete hashMap[oldId]
    claimed.add(nextId)
    relinked.push({ from: oldId, to: nextId })
  }
  pruneMissingMappings(notes, taskMap, hashMap)
  return { relinked }
}
