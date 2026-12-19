import { describe, it, expect } from 'vitest'
import { pruneMissingMappings, reconcileMovedProjectMappings } from '../src/yougileMappings.js'

describe('restoring YouGile after transferring settings', () => {
  it('allows remote tasks for missing local notes to be imported again', () => {
    const tasks = { missing: 'remote-1', present: 'remote-2' }
    const hashes = { missing: 'old', present: 'current' }
    pruneMissingMappings([{ id: 'present' }], tasks, hashes)
    expect(tasks).toEqual({ present: 'remote-2' })
    expect(hashes).toEqual({ present: 'current' })
  })

  it('re-links a project note moved outside the app when its content still matches the last sync hash', async () => {
    const notes = [
      { id: 'Archive/moved.md', content: 'same body' },
      { id: 'Other.md', content: 'other' },
    ]
    const tasks = { 'Inbox/moved.md': 'task-1' }
    const hashes = { 'Inbox/moved.md': 'h:same body' }
    const hashOf = text => 'h:' + text
    const result = await reconcileMovedProjectMappings(notes, tasks, hashes, hashOf)
    expect(result.relinked).toEqual([{ from: 'Inbox/moved.md', to: 'Archive/moved.md' }])
    expect(tasks).toEqual({ 'Archive/moved.md': 'task-1' })
    expect(hashes).toEqual({ 'Archive/moved.md': 'h:same body' })
  })

  it('does not guess for ambiguous or modified external moves and prunes unmapped stale paths', async () => {
    const hashOf = text => 'h:' + text
    const tasks = { old: 'task-1' }
    const hashes = { old: 'h:body' }
    await reconcileMovedProjectMappings([
      { id: 'A/copy.md', content: 'body' },
      { id: 'B/copy.md', content: 'body' },
    ], tasks, hashes, hashOf)
    expect(tasks).toEqual({})
    expect(hashes).toEqual({})

    const modifiedTasks = { old: 'task-1' }
    const modifiedHashes = { old: 'h:body' }
    await reconcileMovedProjectMappings([{ id: 'Moved/edited.md', content: 'edited' }], modifiedTasks, modifiedHashes, hashOf)
    expect(modifiedTasks).toEqual({})
    expect(modifiedHashes).toEqual({})

    const kept = { 'Other/keep.md': 'task-2' }
    const keptHashes = { 'Other/keep.md': 'h:x' }
    await reconcileMovedProjectMappings([{ id: 'Other/keep.md', content: 'x' }], kept, keptHashes, hashOf)
    expect(kept).toEqual({ 'Other/keep.md': 'task-2' })
  })
})
