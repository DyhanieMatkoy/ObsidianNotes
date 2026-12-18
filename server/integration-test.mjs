/**
 * One-off end-to-end check of the server sync loop (run manually):
 *   node server/integration-test.mjs
 * Starts nothing itself — expects the service on 127.0.0.1:18787 with
 * SYNC_TOKENS=testtoken123 (see the command in the docs). Simulates two
 * devices syncing through the real HTTP API + the pure engine.
 */
import { buildSshSyncPlan, syncKeyOf } from '../web/src/sshSyncEngine.js'
import * as api from '../web/src/sshSyncApi.js'

const BASE = 'http://127.0.0.1:18787'
const TOKEN = 'testtoken123'

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

function device(name) {
  // A "device" is a local vault (Map id->note) + its hashMap from settings.
  return { name, notes: new Map(), hashMap: {} }
}

async function sync(dev, { expectConflicts = 0 } = {}) {
  const localNotes = [...dev.notes.values()]
  const remoteNotes = await api.listNotes(BASE, TOKEN)
  const localHashes = {}, remoteHashes = {}
  for (const n of localNotes) localHashes[n.id] = await sha256(syncKeyOf(n))
  for (const n of remoteNotes) remoteHashes[n.id] = await sha256(syncKeyOf(n))

  const plan = buildSshSyncPlan({ localNotes, remoteNotes, localHashes, remoteHashes, hashMap: dev.hashMap })

  const problems = []
  if (plan.conflicts.length !== expectConflicts) {
    problems.push(`${dev.name}: expected ${expectConflicts} conflicts, got ${plan.conflicts.length} (${plan.conflicts.map(c => c.kind).join(',')})`)
  }
  for (const op of plan.operations) {
    if (op.type === 'push' || op.type === 'createRemote') await api.putNote(BASE, TOKEN, op.note)
    else if (op.type === 'deleteRemote') await api.deleteNote(BASE, TOKEN, op.id)
    else if (op.type === 'pull') dev.notes.set(op.remote.id, { ...op.remote })
    else if (op.type === 'importRemote') dev.notes.set(op.remote.id, { ...op.remote })
    else if (op.type === 'deleteLocal') dev.notes.delete(op.id)
    // 'forget': hashMap entry already dropped in plan.newHashMap
  }
  dev.hashMap = plan.newHashMap
  return { plan, problems }
}

let failures = 0
function check(cond, label) {
  console.log((cond ? '  ✓ ' : '  ✗ ') + label)
  if (!cond) failures++
}

const A = device('A'), B = device('B')

console.log('— device A creates a note, syncs (first upload)')
A.notes.set('note_a1', { id: 'note_a1', name: 'First', content: 'hello', format: 'md', folder: '', created: 1, modified: 2 })
{
  const { problems } = await sync(A)
  check(problems.length === 0, problems.join('; ') || 'plan clean')
  const remote = await api.listNotes(BASE, TOKEN)
  check(remote.some(n => n.id === 'note_a1' && n.content === 'hello'), 'note on server')
}

console.log('— device B syncs (imports it)')
{
  await sync(B)
  check(B.notes.get('note_a1')?.content === 'hello', 'B imported note_a1')
}

console.log('— A edits, B untouched → push/pull')
A.notes.set('note_a1', { ...A.notes.get('note_a1'), content: 'hello v2', modified: 3 })
{
  const { plan } = await sync(A)
  check(plan.summary.push === 1, 'A pushed the edit')
  await sync(B)
  check(B.notes.get('note_a1')?.content === 'hello v2', 'B pulled the edit')
}

console.log('— B creates a note; A imports it')
B.notes.set('note_b1', { id: 'note_b1', name: 'From B', content: 'bees', format: 'md', folder: 'X', created: 4, modified: 5 })
{
  await sync(B)
  await sync(A)
  check(A.notes.get('note_b1')?.content === 'bees', 'A imported note_b1 (folder=' + A.notes.get('note_b1')?.folder + ')')
}

console.log('— A deletes its note → propagates to B')
A.notes.delete('note_a1')
{
  const { plan } = await sync(A)
  check(plan.summary.deleteRemote === 1, 'A tombstoned note_a1')
  const { plan: planB } = await sync(B)
  check(planB.summary.deleteLocal === 1, 'B deleted note_a1 locally')
  check(!B.notes.has('note_a1'), 'B no longer has note_a1')
}

console.log('— conflicting edits → conflict surfaced, remote-wins resolution')
B.notes.set('note_b1', { ...B.notes.get('note_b1'), content: 'B edit', modified: 6 })
{
  // B pushes its edit first.
  await sync(B)
  // Now A edits the SAME note offline (its lastHash predates B's edit).
  A.notes.set('note_b1', { ...A.notes.get('note_b1'), content: 'A edit', modified: 7 })
  const { plan } = await sync(A, { expectConflicts: 1 })
  check(plan.conflicts[0]?.kind === 'edit-edit', 'A got an edit-edit conflict')
  // Resolve as "keep remote".
  const remote = (await api.listNotes(BASE, TOKEN)).find(n => n.id === 'note_b1')
  A.notes.set('note_b1', { ...remote })
  A.hashMap['note_b1'] = await sha256(syncKeyOf(remote))
}

console.log('— steady state: nothing to do')
{
  const { plan: pA } = await sync(A)
  const { plan: pB } = await sync(B)
  check(pA.summary.skip === 1 && pB.summary.skip === 1, `both devices skip (A skip=${pA.summary.skip}, B skip=${pB.summary.skip})`)
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
