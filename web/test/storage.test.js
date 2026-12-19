import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

let storage, profiles, cache
beforeEach(async () => {
  vi.resetModules()
  cache = new Map()
  vi.stubGlobal('localStorage', {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, String(value)),
    removeItem: key => cache.delete(key),
  })
  vi.stubGlobal('crypto', { randomUUID: () => 'uuid-1' })
  profiles = await import('../src/profiles.js')
  storage = await import('../src/storage.js')
})
afterEach(() => { vi.unstubAllGlobals() })

const VAULT = 'obsidian_notes_vault'
const JOURNAL = 'obsidian_notes_vault_journal'

function legacySeed() {
  cache.set(VAULT, JSON.stringify({
    legacy: { id: 'legacy', name: 'Legacy', content: 'old text', folder: 'Docs/Sub', source: 'yougile', sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1' },
  }))
}

describe('internal vault: versioned storage and folders', () => {
  it('derives ancestors from legacy note.folder without mutating notes, then persists explicit empty folders', () => {
    legacySeed()
    expect(storage.listFolders()).toEqual(['Docs', 'Docs/Sub'])
    // Reading legacy data does not rewrite the stored representation.
    expect(JSON.parse(cache.get(VAULT)).legacy.folder).toBe('Docs/Sub')
    storage.createFolder('Projects/Empty')
    const parsed = JSON.parse(cache.get(VAULT))
    expect(parsed.version).toBe(2)
    expect(parsed.folders).toContain('Projects')
    expect(parsed.folders).toContain('Projects/Empty')
    expect(parsed.notes.legacy).toMatchObject({ id: 'legacy', folder: 'Docs/Sub', sourceProjectId: 'p1', content: 'old text' })
    expect(storage.listFolders()).toEqual(['Docs', 'Docs/Sub', 'Projects', 'Projects/Empty'])
    expect(() => storage.createFolder('projects/empty')).toThrow(/уже существует/)
    expect(() => storage.createFolder('CON')).toThrow(/Зарезервированное/)
  })

  it('keeps explicit folders through note deletion and drops implicit ones', () => {
    storage.createFolder('Explicit')
    const a = storage.createNote('A', 'body', false, 'Implicit/Deep')
    expect(storage.listFolders()).toEqual(['Explicit', 'Implicit', 'Implicit/Deep'])
    storage.deleteNote(a.id)
    expect(storage.listFolders()).toEqual(['Explicit'])
  })

  it('moves and renames folders recursively preserving note id, content and source fields, including empty children', () => {
    storage.createFolder('New')
    storage.createFolder('Old/Empty')
    const note = storage.createNote('Plan', 'content', false, 'Old/Sub')
    const note2 = storage.createNote('Nested', 'more', false, 'Old/Sub/Deep')
    storage.moveFolder('Old', 'New/Location')
    const all = storage.getAllNotes()
    expect(all.find(n => n.id === note.id)).toMatchObject({ id: note.id, name: 'Plan', content: 'content', folder: 'New/Location/Sub' })
    expect(all.find(n => n.id === note2.id).folder).toBe('New/Location/Sub/Deep')
    expect(storage.listFolders()).toEqual(['New', 'New/Location', 'New/Location/Empty', 'New/Location/Sub', 'New/Location/Sub/Deep'])
    storage.createFolder('Other')
    expect(() => storage.moveFolder('New/Location', 'New/Location/Sub/Into')).toThrow(/внутрь/)
    expect(() => storage.moveFolder('Other', 'New/Location')).toThrow(/уже существует/)
    // Moving into a nested destination works and updates all descendants.
    const targetNote = storage.createNote('TargetNote', 'other', false, 'New/Location/Sub/Target')
    storage.createFolder('Target')
    storage.moveFolder('New/Location/Sub', 'Target/Sub')
    expect(storage.getNote(targetNote.id).folder).toBe('Target/Sub/Target')
    // Moving back requires the old destination to be free again.
    expect(() => storage.moveFolder('Target/Sub', 'New/Location/Sub')).not.toThrow()
    expect(storage.getNote(targetNote.id).folder).toBe('New/Location/Sub/Target')
    expect(storage.getNote(note.id).folder).toBe('New/Location/Sub')
    expect(storage.getNote(note2.id).folder).toBe('New/Location/Sub/Deep')
    expect(storage.listFolders()).toEqual(expect.arrayContaining(['New/Location/Empty', 'New/Location/Sub/Deep']))
  })

  it('moves/renames notes with collisions rejected and preserves YouGile source fields', () => {
    const note = storage.createNote('Task', 'text', false, 'Inbox')
    storage.saveNote({ ...storage.getNote(note.id), source: 'yougile', sourceProjectId: 'p', sourceColumnId: 'c', sourceTaskId: 't' })
    storage.createFolder('Archive')
    storage.moveNote(note.id, { folder: 'Archive', name: 'Done' })
    expect(storage.getNote(note.id)).toMatchObject({
      id: note.id, name: 'Done', folder: 'Archive', content: 'text',
      source: 'yougile', sourceProjectId: 'p', sourceColumnId: 'c', sourceTaskId: 't',
    })
    const other = storage.createNote('done', '', false, 'Archive')
    expect(() => storage.moveNote(note.id, { name: 'DONE' })).toThrow(/уже существует/)
    expect(storage.getNote(other.id).name).toBe('done')
    expect(() => storage.moveNote(note.id, { folder: 'Missing' })).toThrow(/не найдена/)
    expect(() => storage.moveNote(note.id, { name: '' })).toThrow(/пустым/)
  })

  it('requires explicit recursive flag to delete non-empty folders and reports stats', () => {
    storage.createFolder('Tree/EmptyChild')
    const n = storage.createNote('A', '', false, 'Tree/Sub')
    expect(storage.folderStats('Tree')).toMatchObject({ exists: true, notes: 1, subfolders: 2, empty: false })
    expect(() => storage.deleteFolder('Tree')).toThrow(/не пуста/)
    expect(() => storage.deleteFolder('Missing')).toThrow(/не найдена/)
    expect(storage.getNote(n.id)).toBeTruthy()
    const result = storage.deleteFolder('Tree', { recursive: true })
    expect(result).toMatchObject({ removedNotes: 1, removedFolders: 3 })
    expect(storage.getNote(n.id)).toBeNull()
    expect(storage.listFolders()).toEqual([])
    storage.createFolder('Empty')
    expect(storage.folderStats('Empty')).toMatchObject({ exists: true, notes: 0, subfolders: 0, empty: true })
    expect(storage.deleteFolder('Empty')).toMatchObject({ removedNotes: 0, removedFolders: 1 })
  })
})

describe('internal vault: consistency, quota, recovery and isolation', () => {
  it('reports quota failure without losing existing data or leaving a failed journal behind', () => {
    const note = storage.createNote('Keep', 'safe')
    const snapshot = cache.get(VAULT)
    const originalSet = localStorage.setItem
    localStorage.setItem = (key, value) => {
      if (key === VAULT) {
        const err = new Error('quota')
        err.name = 'QuotaExceededError'
        throw err
      }
      originalSet(key, value)
    }
    let thrown
    try { storage.createNote('Fail', 'new') } catch (error) { thrown = error }
    localStorage.setItem = originalSet
    expect(thrown.code).toBe('QUOTA_EXCEEDED')
    expect(thrown.message).toMatch(/недостаточно места/)
    expect(cache.get(VAULT)).toBe(snapshot)
    expect(cache.has(JOURNAL)).toBe(false)
    expect(storage.getNote(note.id).name).toBe('Keep')
    expect(storage.getAllNotes()).toHaveLength(1)
  })

  it('recovers an interrupted write from the journal and repairs the primary key', () => {
    storage.createNote('Old', 'old')
    const oldState = JSON.parse(cache.get(VAULT))
    const next = {
      version: 2,
      revision: oldState.revision + 1,
      updatedAt: new Date().toISOString(),
      notes: { ...oldState.notes, recovered: { id: 'recovered', name: 'Recovered', content: 'new', folder: 'AfterCrash' } },
      folders: ['AfterCrash/Empty'],
    }
    cache.set(JOURNAL, JSON.stringify(next))
    expect(storage.getNote('recovered').name).toBe('Recovered')
    expect(storage.listFolders()).toContain('AfterCrash/Empty')
    expect(cache.has(JOURNAL)).toBe(false)
    expect(JSON.parse(cache.get(VAULT)).notes.recovered.name).toBe('Recovered')
  })

  it('refuses to overwrite a corrupted vault and reports the problem', () => {
    cache.set(VAULT, '{broken json')
    expect(storage.getAllNotes()).toEqual([])
    let thrown
    try { storage.createNote('X') } catch (error) { thrown = error }
    expect(thrown.code).toBe('CORRUPTED_VAULT')
    expect(cache.get(VAULT)).toBe('{broken json')
  })

  it('isolates notes, folders and tree UI state per profile', () => {
    storage.createFolder('Default/Empty')
    storage.createNote('DefaultNote', 'd')
    storage.saveTreeState('vault', { expanded: ['Default'], selectedFolder: 'Default' })
    profiles.profilesState.activeId = 'work'
    expect(storage.getAllNotes()).toEqual([])
    expect(storage.listFolders()).toEqual([])
    expect(storage.getTreeState('vault')).toEqual({ expanded: [], selectedFolder: '' })
    storage.createFolder('Work/Empty')
    storage.saveTreeState('vault', { expanded: ['Work'], selectedFolder: 'Work' })
    profiles.profilesState.activeId = 'default'
    expect(storage.getAllNotes().map(n => n.name)).toEqual(['DefaultNote'])
    expect(storage.listFolders()).toEqual(['Default', 'Default/Empty'])
    expect(storage.getTreeState('vault')).toEqual({ expanded: ['Default'], selectedFolder: 'Default' })
  })
})

describe('internal vault: export/import compatibility', () => {
  it('exports versioned notes+folders including empty folders and merges imports by note id and folder union', () => {
    storage.createFolder('Empty/FolderA')
    const a = storage.createNote('A', 'a', false, 'Notes')
    const json = storage.exportVault()
    const parsed = JSON.parse(json)
    expect(parsed.version).toBe(2)
    expect(parsed.notes[a.id].name).toBe('A')
    expect(parsed.folders).toEqual(expect.arrayContaining(['Empty', 'Empty/FolderA', 'Notes']))
    expect(storage.summarizeVaultExport(json)).toEqual({ version: 2, notes: 1, folders: 3 })

    // Import into a clean profile: notes and empty folders restored.
    profiles.profilesState.activeId = 'second'
    const result = storage.importVault(json)
    expect(result).toEqual({ notes: 1, folders: 3 })
    expect(storage.listFolders()).toEqual(['Empty', 'Empty/FolderA', 'Notes'])
    expect(storage.getNote(a.id).content).toBe('a')

    // Merge: keep unrelated local data, union folders and replace colliding ids.
    storage.createFolder('Local/Empty')
    storage.createNote('Local', 'local')
    const incoming = JSON.stringify({
      version: 2,
      notes: { [a.id]: { id: a.id, name: 'A2', content: 'updated', folder: 'Notes' } },
      folders: ['Incoming/Empty'],
    })
    storage.importVault(incoming)
    expect(storage.getNote(a.id).content).toBe('updated')
    expect(storage.getAllNotes().map(n => n.name).sort()).toEqual(['A2', 'Local'])
    expect(storage.listFolders()).toEqual(expect.arrayContaining(['Empty', 'Empty/FolderA', 'Incoming/Empty', 'Local/Empty', 'Notes']))
  })

  it('reads legacy flat vault exports and version-1 bundles', () => {
    storage.importVault(JSON.stringify({ old1: { id: 'old1', name: 'Old', content: 'legacy', folder: 'Legacy/Dir' } }))
    expect(storage.getNote('old1')).toMatchObject({ name: 'Old', folder: 'Legacy/Dir' })
    expect(storage.listFolders()).toEqual(['Legacy', 'Legacy/Dir'])

    storage.createFolder('Bundle/Empty')
    const bundleV1 = JSON.stringify({
      version: 1,
      settings: { theme: 'dark' },
      vault: { b1: { id: 'b1', name: 'B1', content: 'one', folder: 'Old/Sub' } },
      recentProjects: ['recent'],
    })
    storage.importBundle(bundleV1)
    expect(storage.getSettings().theme).toBe('dark')
    expect(storage.getNote('b1').folder).toBe('Old/Sub')
    expect(storage.getNote('old1')).toBeNull()
    expect(storage.listFolders()).toEqual(['Old', 'Old/Sub'])

    storage.createFolder('Bundle/Empty')
    const v2 = storage.exportBundle()
    expect(JSON.parse(v2).version).toBe(2)
    expect(JSON.parse(v2).vault.folders).toContain('Bundle/Empty')
    profiles.profilesState.activeId = 'third'
    storage.importBundle(v2)
    expect(storage.listFolders()).toEqual(['Bundle', 'Bundle/Empty', 'Old', 'Old/Sub'])
    expect(storage.getAllNotes().map(n => n.name)).toEqual(['B1'])
  })

  it('rejects malformed exports and unsupported versions without modifying current data', () => {
    storage.createNote('Safe', 'keep')
    expect(() => storage.importVault('not json')).toThrow(/Некорректный JSON/)
    expect(() => storage.importVault(JSON.stringify({ version: 99, notes: {} }))).toThrow(/Неподдерживаемая версия/)
    expect(() => storage.importVault(JSON.stringify({ version: 2, notes: [] }))).toThrow(/отсутствует/)
    expect(storage.getAllNotes().map(n => n.name)).toEqual(['Safe'])
  })

  it('merges explicit folders from SSH sync and lists only explicit ones', () => {
    storage.createNote('Note', 'body', false, 'Implicit/Folder')
    expect(storage.listExplicitFolders()).toEqual([])
    storage.createFolder('Local/Empty')
    expect(storage.listExplicitFolders()).toEqual(['Local', 'Local/Empty'])
    const result = storage.mergeExplicitFolders(['Remote/Empty', 'Local/Empty', '../bad', ''])
    expect(result.folders).toEqual(['Local', 'Local/Empty', 'Remote', 'Remote/Empty'])
    expect(result.added).toBe(2)
    expect(storage.listExplicitFolders()).toEqual(['Local', 'Local/Empty', 'Remote', 'Remote/Empty'])
    expect(storage.mergeExplicitFolders(['Local/Empty', 'Remote/Empty']).added).toBe(0)
    expect(storage.listFolders()).toEqual(expect.arrayContaining(['Implicit', 'Implicit/Folder', 'Remote/Empty']))
  })

  it('finds a locally moved/renamed YouGile note by source ids and preserves its fields on next import', () => {
    const note = storage.createNote('Task', 'imported body', false, 'YouGile/Project [p1]')
    storage.saveNote({
      ...storage.getNote(note.id),
      source: 'yougile', sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1',
    })
    storage.createFolder('Archive')
    storage.moveNote(note.id, { folder: 'Archive', name: 'Local rename' })
    const found = storage.findByYouGileSource('p1', 't1')
    expect(found).toMatchObject({
      id: note.id, folder: 'Archive', name: 'Local rename',
      source: 'yougile', sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1',
    })
    // Simulated next import updates the same note in place (no duplicate).
    storage.saveNote({ ...found, content: 'remote update', name: 'Remote title' })
    expect(storage.getAllNotes()).toHaveLength(1)
    expect(storage.findByYouGileSource('p1', 't1')).toMatchObject({
      id: note.id, folder: 'Archive', content: 'remote update', name: 'Remote title',
      sourceProjectId: 'p1', sourceColumnId: 'c1', sourceTaskId: 't1',
    })
  })
})
