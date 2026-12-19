import { describe, it, expect, vi } from 'vitest'
import {
  loadProjectSync, saveProjectSync, PROJECT_SYNC_FILE,
  makeImportEntry, remapProjectSyncPaths, remapStoredProjectSyncPaths,
  resolveProjectImportTarget,
} from '../src/yougileProjectState.js'

function memory(initial) {
  let value = initial
  return {
    readFile: vi.fn(async () => { if (value === undefined) { const e = new Error('missing'); e.name = 'NotFoundError'; throw e }; return value }),
    writeFile: vi.fn(async (path, data) => { expect(path).toBe(PROJECT_SYNC_FILE); value = data }),
    get value() { return value },
  }
}

describe('project YouGile metadata', () => {
  it('migrates existing mappings and retains identity across sessions', async () => {
    const adapter = memory()
    const first = await loadProjectSync(adapter, { containerTitle: 'old mirror', sync: { ygTaskMap: { 'a.md': 'task' } } })
    const second = await loadProjectSync(adapter)
    expect(second).toEqual(first)
    expect(second.sync.ygTaskMap['a.md']).toBe('task')
    expect(second.containerTitle).toBe('old mirror')
    second.imports.x = { path: 'a.md', hash: 'hash' }
    await saveProjectSync(adapter, second)
    expect((await loadProjectSync(adapter)).imports.x.path).toBe('a.md')
  })
  it('does not replace corrupt metadata', async () => {
    const adapter = memory('{bad')
    await expect(loadProjectSync(adapter)).rejects.toThrow()
    expect(adapter.writeFile).not.toHaveBeenCalled()
  })
  it('does not replace metadata on a network failure', async () => {
    const adapter = { readFile: vi.fn().mockRejectedValue(new Error('network failure')), writeFile: vi.fn() }
    await expect(loadProjectSync(adapter)).rejects.toThrow('network failure')
    expect(adapter.writeFile).not.toHaveBeenCalled()
  })

  it('stores source ids on import entries and preserves them when updating', () => {
    const created = makeImportEntry({ projectId: 'p1', columnId: 'c1', taskId: 't1', path: 'YouGile/P/task [t1].md', hash: 'h1' })
    expect(created).toMatchObject({
      path: 'YouGile/P/task [t1].md', hash: 'h1',
      sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1',
    })
    const updated = makeImportEntry({
      projectId: 'p1', columnId: 'c2', taskId: 't1',
      path: 'Moved/task [t1].md', hash: 'h2', previous: created,
    })
    expect(updated).toMatchObject({
      path: 'Moved/task [t1].md', hash: 'h2',
      sourceProjectId: 'p1', sourceColumnId: 'c2', sourceTaskId: 't1',
    })
  })

  it('remaps path-keyed sync maps and import paths after file/folder moves', () => {
    const metadata = {
      version: 1,
      id: 'meta',
      containerTitle: 'Obsidian Notes - meta',
      sync: {
        ygTaskMap: { 'Inbox/task [t1].md': 'task-1', 'Other/keep.md': 'task-2' },
        ygHashMap: { 'Inbox/task [t1].md': 'h1', 'Other/keep.md': 'h2' },
        ygObsColumnId: 'col',
      },
      imports: {
        'p1:t1': {
          path: 'Inbox/task [t1].md', hash: 'h1',
          sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1',
        },
        'p1:t2': {
          path: 'Inbox/sub/t2 [t2].md', hash: 'h2',
          sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't2',
        },
      },
    }
    const next = remapProjectSyncPaths(metadata, [{ from: 'Inbox', to: 'Archive/Inbox', dir: true }])
    expect(next.sync.ygTaskMap).toEqual({ 'Archive/Inbox/task [t1].md': 'task-1', 'Other/keep.md': 'task-2' })
    expect(next.sync.ygHashMap).toEqual({ 'Archive/Inbox/task [t1].md': 'h1', 'Other/keep.md': 'h2' })
    expect(next.sync.ygObsColumnId).toBe('col')
    expect(next.imports['p1:t1']).toMatchObject({
      path: 'Archive/Inbox/task [t1].md',
      sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1',
    })
    expect(next.imports['p1:t2'].path).toBe('Archive/Inbox/sub/t2 [t2].md')
    // Original object is not mutated.
    expect(metadata.imports['p1:t1'].path).toBe('Inbox/task [t1].md')
  })

  it('updates stored metadata after moves without creating or overwriting corrupt files', async () => {
    const missing = memory()
    expect(await remapStoredProjectSyncPaths(missing, [{ from: 'a.md', to: 'b.md' }])).toMatchObject({ updated: false, missing: true })
    expect(missing.writeFile).not.toHaveBeenCalled()

    const corrupt = memory('{bad')
    const result = await remapStoredProjectSyncPaths(corrupt, [{ from: 'a.md', to: 'b.md' }])
    expect(result.updated).toBe(false)
    expect(result.error).toBeTruthy()
    expect(corrupt.writeFile).not.toHaveBeenCalled()
    expect(corrupt.value).toBe('{bad')

    const valid = memory(JSON.stringify({
      version: 1, id: 'm', containerTitle: 'M',
      sync: { ygTaskMap: { 'a.md': 't1' }, ygHashMap: { 'a.md': 'h1' } },
      imports: { 'p1:t1': { path: 'a.md', hash: 'h1', sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1' } },
    }))
    const updated = await remapStoredProjectSyncPaths(valid, [{ from: 'a.md', to: 'sub/b.md', dir: false }])
    expect(updated.updated).toBe(true)
    expect(updated.metadata.sync.ygTaskMap['sub/b.md']).toBe('t1')
    expect(updated.metadata.imports['p1:t1'].path).toBe('sub/b.md')
    expect(JSON.parse(valid.value).imports['p1:t1'].sourceTaskId).toBe('t1')
  })
})

describe('project YouGile import lookup for locally moved notes', () => {
  const hash = text => 'h:' + text
  const notes = [
    { id: 'Archive/moved.md', content: 'body' },
    { id: 'Other/a.md', content: 'other' },
  ]
  const imports = {
    'p1:t1': { path: 'Inbox/moved.md', hash: 'h:body', sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1' },
  }

  it('matches the mapped path when not moved', async () => {
    const target = await resolveProjectImportTarget({
      imports: { 'p1:t1': { ...imports['p1:t1'], path: 'Archive/moved.md' } },
      importKey: 'p1:t1', notes, hashOf: hash,
    })
    expect(target.status).toBe('matched')
    expect(target.existing.id).toBe('Archive/moved.md')
  })

  it('re-links a stale mapping after an in-app move updates metadata', async () => {
    const metadata = { version: 1, id: 'm', imports }
    const remapped = remapProjectSyncPaths(metadata, [{ from: 'Inbox/moved.md', to: 'Archive/moved.md', dir: false }])
    const target = await resolveProjectImportTarget({
      imports: remapped.imports, importKey: 'p1:t1', notes, hashOf: hash,
    })
    expect(target.status).toBe('matched')
    expect(target.existing.id).toBe('Archive/moved.md')
  })

  it('re-links a stale mapping to the only unchanged file with the last imported hash', async () => {
    const stale = { 'p1:t1': { ...imports['p1:t1'] } }
    const target = await resolveProjectImportTarget({
      imports: stale, importKey: 'p1:t1', notes, hashOf: hash,
    })
    expect(target.status).toBe('relinked')
    expect(target.existing.id).toBe('Archive/moved.md')
    expect(stale['p1:t1'].path).toBe('Archive/moved.md')
  })

  it('does not guess when several files match, and treats modified external moves as missing', async () => {
    const duplicateNotes = [
      { id: 'A/copy.md', content: 'body' },
      { id: 'B/copy.md', content: 'body' },
    ]
    const ambiguous = await resolveProjectImportTarget({
      imports: { 'p1:t1': { ...imports['p1:t1'] } },
      importKey: 'p1:t1', notes: duplicateNotes, hashOf: hash,
    })
    expect(ambiguous.status).toBe('ambiguous')
    expect(ambiguous.candidates).toEqual(['A/copy.md', 'B/copy.md'])

    const modified = await resolveProjectImportTarget({
      imports: { 'p1:t1': { ...imports['p1:t1'] } },
      importKey: 'p1:t1',
      notes: [{ id: 'Archive/moved.md', content: 'edited after move' }],
      hashOf: hash,
    })
    expect(modified.status).toBe('missing')
  })
})
