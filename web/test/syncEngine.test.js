import { describe, it, expect } from 'vitest'
import { decideSyncAction, buildSyncPlan, applyPlanToLocalNotes } from '../src/syncEngine.js'

// Simple stub hash for deterministic tests.
const hash = s => 'h:' + s

const baseNote = (id, content) => ({ id, name: 'Note ' + id, content })
const baseTask = (id, description) => ({ id, title: 'Task ' + id, description })

describe('syncEngine — decideSyncAction', () => {
  it('skips when neither side changed since last sync', () => {
    const r = decideSyncAction({ localHash: 'h1', remoteHash: 'h1', lastHash: 'h1' })
    expect(r.action).toBe('skip')
  })

  it('pushes when local changed and remote is unchanged', () => {
    const r = decideSyncAction({ localHash: 'h2', remoteHash: 'h1', lastHash: 'h1' })
    expect(r.action).toBe('push')
    expect(r.newHash).toBe('h2')
  })

  it('pulls when remote changed and local is unchanged', () => {
    const r = decideSyncAction({ localHash: 'h1', remoteHash: 'h3', lastHash: 'h1' })
    expect(r.action).toBe('pull')
    expect(r.newHash).toBe('h3')
  })

  it('reports a conflict when both sides changed', () => {
    const r = decideSyncAction({ localHash: 'h2', remoteHash: 'h3', lastHash: 'h1' })
    expect(r.action).toBe('conflict')
    // Default policy: remote wins, so newHash is the remote hash.
    expect(r.newHash).toBe('h3')
  })

  it('treats an undefined lastHash as "everything is new" -> conflict', () => {
    const r = decideSyncAction({ localHash: 'h2', remoteHash: 'h3', lastHash: undefined })
    expect(r.action).toBe('conflict')
  })
})

describe('syncEngine — buildSyncPlan', () => {
  it('creates tasks for brand-new notes (no mapping)', () => {
    const plan = buildSyncPlan({
      localNotes: [baseNote('n1', 'hello')],
      remoteTasks: [],
      taskMap: {},
      hashMap: {},
      hash,
    })
    expect(plan.operations).toHaveLength(1)
    expect(plan.operations[0]).toMatchObject({
      type: 'create',
      noteId: 'n1',
      title: 'Note n1',
      description: 'hello',
    })
    expect(plan.summary.create).toBe(1)
    expect(plan.summary.skip).toBe(0)
  })

  it('skips notes that have not changed on either side', () => {
    const plan = buildSyncPlan({
      localNotes: [baseNote('n1', 'same')],
      remoteTasks: [baseTask('t1', 'same')],
      taskMap: { n1: 't1' },
      hashMap: { n1: hash('same') }, // matches both -> no change
      hash,
    })
    expect(plan.summary.skip).toBe(1)
    expect(plan.operations).toHaveLength(0)
  })

  it('pushes when only local changed', () => {
    const plan = buildSyncPlan({
      localNotes: [baseNote('n1', 'local-new')],
      remoteTasks: [baseTask('t1', 'old')],
      taskMap: { n1: 't1' },
      hashMap: { n1: hash('old') },
      hash,
    })
    expect(plan.summary.push).toBe(1)
    expect(plan.operations[0]).toMatchObject({ type: 'update', taskId: 't1', description: 'local-new' })
    expect(plan.newHashMap.n1).toBe(hash('local-new'))
  })

  it('pulls when only remote changed', () => {
    const plan = buildSyncPlan({
      localNotes: [baseNote('n1', 'old')],
      remoteTasks: [baseTask('t1', 'remote-new')],
      taskMap: { n1: 't1' },
      hashMap: { n1: hash('old') },
      hash,
    })
    expect(plan.summary.pull).toBe(1)
    expect(plan.operations[0]).toMatchObject({
      type: 'overwriteLocal',
      noteId: 'n1',
      content: 'remote-new',
    })
    expect(plan.newHashMap.n1).toBe(hash('remote-new'))
  })

  describe('conflict resolution', () => {
    const conflictArgs = {
      localNotes: [baseNote('n1', 'local-edit')],
      remoteTasks: [baseTask('t1', 'remote-edit')],
      taskMap: { n1: 't1' },
      hashMap: { n1: hash('base') },
      hash,
    }

    it('default policy: remote wins, overwrites local, marks as conflict', () => {
      const plan = buildSyncPlan(conflictArgs)
      expect(plan.summary.conflict).toBe(1)
      expect(plan.operations[0]).toMatchObject({
        type: 'overwriteLocal',
        noteId: 'n1',
        content: 'remote-edit',
        conflict: true,
      })
    })

    it('custom resolver can pick local instead of remote', () => {
      const plan = buildSyncPlan({
        ...conflictArgs,
        conflictResolver: () => 'local',
      })
      expect(plan.summary.push).toBe(1)
      expect(plan.summary.conflict).toBe(0)
      expect(plan.operations[0].type).toBe('update')
      expect(plan.operations[0].description).toBe('local-edit')
    })

    it('resolver receives both the note and the task', () => {
      const received = []
      buildSyncPlan({
        ...conflictArgs,
        conflictResolver: (note, task) => { received.push({ note, task }); return 'remote' },
      })
      expect(received).toHaveLength(1)
      expect(received[0].note.id).toBe('n1')
      expect(received[0].task.id).toBe('t1')
    })
  })

  it('imports remote tasks that have no local counterpart', () => {
    const plan = buildSyncPlan({
      localNotes: [],
      remoteTasks: [baseTask('t-only', 'remote-only body')],
      taskMap: {},
      hashMap: {},
      hash,
    })
    expect(plan.importedNotes).toHaveLength(1)
    expect(plan.importedNotes[0]).toMatchObject({
      name: 'Task t-only',
      content: 'remote-only body',
    })
    expect(plan.summary.pull).toBe(1) // imports count as pulls
  })

  it('recreates a task when the mapped task vanished on remote', () => {
    const plan = buildSyncPlan({
      localNotes: [baseNote('n1', 'body')],
      remoteTasks: [], // mapped task gone
      taskMap: { n1: 't-gone' },
      hashMap: { n1: hash('body') },
      hash,
    })
    expect(plan.summary.create).toBe(1)
    expect(plan.operations[0]).toMatchObject({ type: 'create', noteId: 'n1' })
  })

  it('handles a mixed scenario: skip + push + pull + create + import', () => {
    const plan = buildSyncPlan({
      localNotes: [
        baseNote('skip', 'same'),
        baseNote('push', 'local-new'),
        baseNote('pull', 'old'),
        baseNote('create', 'fresh'),
      ],
      remoteTasks: [
        baseTask('t-skip', 'same'),
        baseTask('t-push', 'old'),
        baseTask('t-pull', 'remote-new'),
        baseTask('import', 'only-on-remote'),
      ],
      taskMap: { skip: 't-skip', push: 't-push', pull: 't-pull' },
      hashMap: { skip: hash('same'), push: hash('old'), pull: hash('old') },
      hash,
    })
    expect(plan.summary).toEqual({ skip: 1, push: 1, pull: 2, create: 1, conflict: 0 })
    expect(plan.importedNotes).toHaveLength(1)
  })

  it('does not mutate the input maps', () => {
    const taskMap = { n1: 't1' }
    const hashMap = { n1: 'h' }
    buildSyncPlan({
      localNotes: [baseNote('n1', 'new')],
      remoteTasks: [baseTask('t1', 'old')],
      taskMap,
      hashMap,
      hash,
    })
    expect(taskMap).toEqual({ n1: 't1' })   // unchanged
    expect(hashMap).toEqual({ n1: 'h' })    // unchanged
  })
})

describe('syncEngine — applyPlanToLocalNotes', () => {
  it('overwrites local content for pull operations', () => {
    const plan = {
      operations: [{ type: 'overwriteLocal', noteId: 'n1', content: 'from-remote' }],
      importedNotes: [],
    }
    const result = applyPlanToLocalNotes([baseNote('n1', 'local')], plan)
    expect(result[0].content).toBe('from-remote')
  })

  it('appends imported notes to the list', () => {
    const plan = {
      operations: [],
      importedNotes: [{ id: 'new1', name: 'Imported', content: 'body' }],
    }
    const result = applyPlanToLocalNotes([baseNote('n1', 'x')], plan)
    expect(result).toHaveLength(2)
    expect(result[1]).toMatchObject({ id: 'new1', name: 'Imported', content: 'body' })
  })

  it('does not mutate the input notes', () => {
    const notes = [baseNote('n1', 'original')]
    const plan = {
      operations: [{ type: 'overwriteLocal', noteId: 'n1', content: 'changed' }],
      importedNotes: [],
    }
    applyPlanToLocalNotes(notes, plan)
    expect(notes[0].content).toBe('original') // input untouched
  })

  it('leaves create / update operations alone (they target the remote)', () => {
    const plan = {
      operations: [{ type: 'update', taskId: 't1', description: 'pushed' }],
      importedNotes: [],
    }
    const result = applyPlanToLocalNotes([baseNote('n1', 'unchanged')], plan)
    expect(result[0].content).toBe('unchanged')
  })
})
