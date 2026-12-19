import { describe, it, expect } from 'vitest'
import { buildSshSyncPlan, syncKeyOf, mergeSshFolders, sameFolderList } from '../src/sshSyncEngine.js'

/**
 * The engine is transport-agnostic and pure — these tests drive it entirely
 * with plain objects and a fake hash function, no fetch or storage.
 * Fake hash: stable per content, obviously different per content.
 */
const hash = s => 'H:' + s

function hashOf(note) { return hash(syncKeyOf(note)) }

/** Build the { id -> hash } maps the caller computes before planning. */
function hashMaps(localNotes, remoteNotes, hashMap) {
  const localHashes = {}
  for (const n of localNotes) localHashes[n.id] = hashOf(n)
  const remoteHashes = {}
  for (const n of remoteNotes) remoteHashes[n.id] = hashOf(n)
  return { localHashes, remoteHashes, hashMap: hashMap || {} }
}

function plan(localNotes, remoteNotes, hashMap) {
  const m = hashMaps(localNotes, remoteNotes, hashMap)
  return buildSshSyncPlan({ localNotes, remoteNotes, ...m })
}

const localNote = (id, name = 'Note', content = 'body', extra = {}) => ({
  id, name, content, format: 'md', folder: '', created: 1, modified: 2, ...extra,
})
const remoteNote = (id, name = 'Note', content = 'body', extra = {}) => ({
  id, name, content, format: 'md', folder: '', created: 1, modified: 2, ...extra,
})

describe('syncKeyOf', () => {
  it('covers name, content, format, folder and fills defaults', () => {
    expect(syncKeyOf({ name: 'a', content: 'b', format: 'md', folder: '' }))
      .toBe(syncKeyOf({ name: 'a', content: 'b' }))
    expect(syncKeyOf({ name: 'a', content: 'b' }))
      .not.toBe(syncKeyOf({ name: 'a', content: 'b2' }))
    expect(syncKeyOf({ name: 'a', content: 'b' }))
      .not.toBe(syncKeyOf({ name: 'a', content: 'b', format: 'html' }))
    expect(syncKeyOf({ name: 'a', content: 'b' }))
      .not.toBe(syncKeyOf({ name: 'a', content: 'b', folder: 'X' }))
  })

  it('ignores metadata fields like modified', () => {
    expect(syncKeyOf({ name: 'a', content: 'b', modified: 1 }))
      .toBe(syncKeyOf({ name: 'a', content: 'b', modified: 999 }))
  })
})

describe('buildSshSyncPlan — steady state & simple transfers', () => {
  it('skips everything when neither side changed', () => {
    const n = localNote('n1')
    const r = remoteNote('n1')
    const hm = { n1: hashOf(n) }
    const p = plan([n], [r], hm)
    expect(p.operations).toEqual([])
    expect(p.conflicts).toEqual([])
    expect(p.summary.skip).toBe(1)
    expect(p.newHashMap).toEqual(hm)
  })

  it('pushes when only the local side changed', () => {
    const n = localNote('n1', 'Note', 'edited')
    const r = remoteNote('n1')
    const p = plan([n], [r], { n1: hashOf(r) })
    expect(p.operations).toEqual([{ type: 'push', id: 'n1', note: n }])
    expect(p.newHashMap.n1).toBe(hashOf(n))
    expect(p.summary.push).toBe(1)
  })

  it('pulls when only the remote side changed', () => {
    const n = localNote('n1')
    const r = remoteNote('n1', 'Note', 'server edit')
    const p = plan([n], [r], { n1: hashOf(n) })
    expect(p.operations).toEqual([{ type: 'pull', id: 'n1', remote: r }])
    expect(p.newHashMap.n1).toBe(hashOf(r))
    expect(p.summary.pull).toBe(1)
  })

  it('creates remote notes for brand-new local notes', () => {
    const n = localNote('new1', 'Fresh', 'text')
    const p = plan([n], [], {})
    expect(p.operations).toEqual([{ type: 'createRemote', id: 'new1', note: n }])
    expect(p.newHashMap.new1).toBe(hashOf(n))
    expect(p.summary.create).toBe(1)
  })

  it('imports server-only notes', () => {
    const r = remoteNote('srv1', 'From server', 'text')
    const p = plan([], [r], {})
    expect(p.operations).toEqual([{ type: 'importRemote', id: 'srv1', remote: r }])
    expect(p.newHashMap.srv1).toBe(hashOf(r))
    expect(p.summary.import).toBe(1)
  })

  it('re-learns the hash when history is lost but content is identical', () => {
    const n = localNote('n1')
    const r = remoteNote('n1')
    const p = plan([n], [r], {}) // no hashMap entry
    expect(p.operations).toEqual([])
    expect(p.conflicts).toEqual([])
    expect(p.summary.skip).toBe(1)
    expect(p.newHashMap.n1).toBe(hashOf(n))
  })

  it('conflicts when history is lost AND content differs', () => {
    const n = localNote('n1', 'Note', 'local version')
    const r = remoteNote('n1', 'Note', 'server version')
    const p = plan([n], [r], {})
    expect(p.conflicts).toHaveLength(1)
    expect(p.conflicts[0].kind).toBe('edit-edit')
    expect(p.conflicts[0].localContent).toBe('local version')
    expect(p.conflicts[0].remoteContent).toBe('server version')
    // No operation queued for the conflicting note.
    expect(p.operations).toEqual([])
  })
})

describe('buildSshSyncPlan — deletions', () => {
  it('propagates a local delete to the server (deleteRemote)', () => {
    const r = remoteNote('n1')
    const p = plan([], [r], { n1: hashOf(r) })
    expect(p.operations).toEqual([{ type: 'deleteRemote', id: 'n1' }])
    expect(p.newHashMap.n1).toBeUndefined()
    expect(p.summary.deleteRemote).toBe(1)
  })

  it('conflicts when local deleted but the server edited meanwhile', () => {
    const r = remoteNote('n1', 'Note', 'server edit')
    const p = plan([], [r], { n1: hashOf(remoteNote('n1')) })
    expect(p.operations).toEqual([])
    expect(p.conflicts).toHaveLength(1)
    expect(p.conflicts[0].kind).toBe('edit-delete-local')
    expect(p.conflicts[0].localContent).toBeNull()
    expect(p.conflicts[0].remoteContent).toBe('server edit')
  })

  it('applies a remote tombstone to an unchanged local note (deleteLocal)', () => {
    const n = localNote('n1')
    const t = remoteNote('n1', 'Note', 'body', { deleted: true })
    const p = plan([n], [t], { n1: hashOf(n) })
    expect(p.operations).toEqual([{ type: 'deleteLocal', id: 'n1' }])
    expect(p.newHashMap.n1).toBeUndefined()
    expect(p.summary.deleteLocal).toBe(1)
  })

  it('conflicts when the server deleted but the local note was edited', () => {
    const n = localNote('n1', 'Note', 'local edit')
    const t = remoteNote('n1', 'Note', 'body', { deleted: true })
    const p = plan([n], [t], { n1: hashOf(remoteNote('n1')) })
    expect(p.operations).toEqual([])
    expect(p.conflicts).toHaveLength(1)
    expect(p.conflicts[0].kind).toBe('edit-delete-remote')
    expect(p.conflicts[0].localContent).toBe('local edit')
    expect(p.conflicts[0].remoteContent).toBeNull()
  })

  it('forgets entries deleted on both sides', () => {
    const t = remoteNote('n1', 'Note', 'body', { deleted: true })
    const p = plan([], [t], { n1: hashOf(remoteNote('n1')) })
    expect(p.operations).toEqual([{ type: 'forget', id: 'n1' }])
    expect(p.newHashMap.n1).toBeUndefined()
    expect(p.summary.forget).toBe(1)
  })

  it('ignores tombstones it has never seen (no hashMap entry, no local note)', () => {
    const t = remoteNote('old', 'Old', 'x', { deleted: true })
    const p = plan([], [t], {})
    expect(p.operations).toEqual([])
    expect(p.summary).toMatchObject({ forget: 0, import: 0 })
  })

  it('forgets hashMap entries whose remote record vanished entirely', () => {
    const p = plan([], [], { ghost: 'H:x' })
    expect(p.operations).toEqual([{ type: 'forget', id: 'ghost' }])
    expect(p.summary.forget).toBe(1)
  })

  it('re-uploads a local note whose remote record vanished (data reset)', () => {
    const n = localNote('n1')
    const p = plan([n], [], { n1: hashOf(n) })
    expect(p.operations).toEqual([{ type: 'createRemote', id: 'n1', note: n }])
    expect(p.summary.create).toBe(1)
  })
})

describe('buildSshSyncPlan — mixed batches', () => {
  it('handles every op type in one plan', () => {
    const unchanged = localNote('keep', 'Keep')
    const edited = localNote('edit', 'Edit', 'new local')
    const fresh = localNote('fresh', 'Fresh')
    const doomed = localNote('doom', 'Doom') // will be deleted locally

    const rUnchanged = remoteNote('keep', 'Keep')
    const rEdited = remoteNote('edit', 'Edit')
    const rDoomed = remoteNote('doom', 'Doom')
    const rIncoming = remoteNote('incoming', 'Incoming', 'from server')

    const hashMap = {
      keep: hashOf(rUnchanged),
      edit: hashOf(rEdited),
      doom: hashOf(rDoomed),
    }

    const p = plan([unchanged, edited, fresh], [rUnchanged, rEdited, rDoomed, rIncoming], hashMap)

    const byType = {}
    for (const op of p.operations) (byType[op.type] ||= []).push(op.id)

    expect(byType.push).toEqual(['edit'])
    expect(byType.createRemote).toEqual(['fresh'])
    expect(byType.deleteRemote).toEqual(['doom'])
    expect(byType.importRemote).toEqual(['incoming'])
    expect(p.summary.skip).toBe(1)

    expect(p.newHashMap.edit).toBe(hashOf(edited))
    expect(p.newHashMap.fresh).toBe(hashOf(fresh))
    expect(p.newHashMap.incoming).toBe(hashOf(rIncoming))
    expect(p.newHashMap.doom).toBeUndefined()
    expect(p.newHashMap.keep).toBe(hashMap.keep)
  })

  it('reports edit-edit conflicts alongside normal ops', () => {
    const clash = localNote('clash', 'Clash', 'local')
    const normal = localNote('normal', 'N', 'new')
    const rClash = remoteNote('clash', 'Clash', 'server')
    const rNormal = remoteNote('normal', 'N')

    const p = plan(
      [clash, normal],
      [rClash, rNormal],
      { clash: hashOf(remoteNote('clash', 'Clash', 'same')), normal: hashOf(rNormal) }
    )

    expect(p.conflicts.map(c => c.id)).toEqual(['clash'])
    expect(p.conflicts[0].kind).toBe('edit-edit')
    expect(p.operations.map(o => o.type)).toEqual(['push'])
    // Conflicting note keeps its old hash until resolved.
    expect(p.newHashMap.clash).toBe(hashOf(remoteNote('clash', 'Clash', 'same')))
  })

  it('after resolving a conflict with a push, the next sync is a clean skip', () => {
    const local = localNote('n1', 'Note', 'local edit')
    const remote = remoteNote('n1', 'Note', 'server edit')
    const oldHash = hashOf(remoteNote('n1', 'Note', 'base'))
    const first = plan([local], [remote], { n1: oldHash })
    expect(first.conflicts).toHaveLength(1)
    // Conflict resolved by pushing local content and storing its new hash on both sides.
    const newHash = hashOf(local)
    const second = plan([local], [local], { n1: newHash })
    expect(second.conflicts).toEqual([])
    expect(second.operations).toEqual([])
    expect(second.summary.skip).toBe(1)
  })

  it('merges explicit folder lists as a sorted union and detects differences', () => {
    expect(mergeSshFolders(['Empty', 'A/Sub'], ['B/Empty', 'A/Sub']))
      .toEqual(['A/Sub', 'B/Empty', 'Empty'])
    expect(mergeSshFolders(undefined, ['X'])).toEqual(['X'])
    expect(sameFolderList(['B', 'A'], ['A', 'B'])).toBe(true)
    expect(sameFolderList(['A'], ['A', 'B'])).toBe(false)
  })
})
