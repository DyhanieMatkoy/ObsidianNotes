/**
 * End-to-end YouGile sync integration test.
 *
 * Runs against the REAL YouGile API. Creates a temporary project, then
 * exercises every endpoint the sync uses — exactly the same calls
 * ensureContainer/listTasks/createTask/updateTask make — and verifies the
 * responses. Cleans up the test project at the end.
 *
 * Usage:
 *   YG_TOKEN=<your-token> node test/yougile-integration.mjs
 */

import { listProjects, createProject, listTasks, createTask, updateTask, getTask, call } from '../src/yougile.js'

const TOKEN = process.env.YG_TOKEN
if (!TOKEN) {
  console.error('❌ YG_TOKEN environment variable required')
  process.exit(2)
}

let step = 0
let failures = 0
const createdProjectIds = []

const log = (l) => console.log(`\n[${++step}] ${l}`)
const check = (cond, msg) => {
  if (cond) { console.log(`   ✓ ${msg}`) }
  else { console.log(`   ✗ ${msg}`); failures++ }
}

async function main() {
  console.log('========================================================')
  console.log(' YouGile sync — end-to-end integration test')
  console.log(` Token: ${TOKEN.slice(0, 12)}…${TOKEN.slice(-4)}`)
  console.log('========================================================')

  // 1. Auth
  log('Auth check: list projects')
  const projects = await listProjects(TOKEN)
  check(Array.isArray(projects) && projects.length >= 0, `auth works — got ${projects.length} projects`)

  // 2. Create isolated test project
  log('Create isolated test project')
  const stamp = Date.now().toString(36)
  const testProjTitle = `__test_obsidian_${stamp}__`
  const testProjId = await createProject(TOKEN, testProjTitle)
  createdProjectIds.push(testProjId)
  check(typeof testProjId === 'string' && testProjId.length > 10, `created project (${testProjId})`)

  // 3. The exact calls ensureContainer makes — boards with projectId
  log('GET /boards?projectId=<id>  (the bug we fixed)')
  const boardsData = await call(`/boards?projectId=${testProjId}&limit=1000`, TOKEN)
  check(boardsData.content?.length === 0, `starts with 0 boards`)

  log('POST /boards with projectId  (the bug we fixed)')
  const board = await call('/boards', TOKEN, 'POST', { title: 'Notes', projectId: testProjId })
  check(typeof board.id === 'string', `created board (${board.id})`)

  // 4. Columns with boardId
  log('GET /columns?boardId=<id>  (the bug we fixed)')
  const colsData = await call(`/columns?boardId=${board.id}&limit=1000`, TOKEN)
  check(colsData.content?.length === 0, `starts with 0 columns`)

  log('POST /columns with boardId  (the bug we fixed)')
  const column = await call('/columns', TOKEN, 'POST', { title: 'Notes', boardId: board.id })
  check(typeof column.id === 'string', `created column (${column.id})`)

  // 5. Push a note (createTask)
  log('POST /tasks — create a note-card')
  const noteBody = `# Test note\n\nThis is markdown body.\n\npass:ENC:fake-encrypted-secret==`
  const taskId = await createTask(TOKEN, column.id, 'My note', noteBody)
  check(typeof taskId === 'string', `created task (${taskId})`)

  // 6. GET cards from YouGile — the main thing you wanted to test
  log('GET /tasks?columnId=<id> — getting cards from YouGile')
  const tasks = await listTasks(TOKEN, column.id)
  check(tasks.length === 1, `got exactly 1 card back (got ${tasks.length})`)
  check(tasks[0]?.title === 'My note', `card title matches: "${tasks[0]?.title}"`)
  check(tasks[0]?.description === noteBody, 'card description round-trips byte-for-byte')
  check(tasks[0]?.id === taskId, 'card id matches')
  console.log('   ↳ card object:')
  console.log('      ' + JSON.stringify(tasks[0], null, 2).split('\n').join('\n      '))

  // 7. Update task (second push)
  log('PUT /tasks/{id} — edit the card')
  await updateTask(TOKEN, taskId, 'My note (edited)', 'new body after edit')
  const after = await getTask(TOKEN, taskId)
  check(after.title === 'My note (edited)', `title updated: "${after.title}"`)
  check(after.description === 'new body after edit', 'description updated')

  // 8. Re-list — confirms list reflects updates
  log('Re-list — confirm update is visible')
  const tasks2 = await listTasks(TOKEN, column.id)
  check(tasks2[0]?.title === 'My note (edited)', 'list reflects updated title')

  // 9. Multi-card retrieval
  log('Add a second card and list both')
  await createTask(TOKEN, column.id, 'Second note', 'body 2')
  const tasks3 = await listTasks(TOKEN, column.id)
  check(tasks3.length === 2, `got 2 cards back (got ${tasks3.length})`)
  check(tasks3.some(t => t.title === 'My note (edited)'), 'first card still present')
  check(tasks3.some(t => t.title === 'Second note'), 'second card present')

  return finish()
}

async function finish() {
  log('Cleanup — delete test projects')
  for (const pid of createdProjectIds) {
    try {
      await call(`/projects/${pid}`, TOKEN, 'DELETE')
      console.log(`   ✓ deleted ${pid}`)
    } catch (e) {
      console.log(`   ! could not delete ${pid}: ${e.message}`)
    }
  }

  console.log('\n========================================================')
  if (failures === 0) {
    console.log(' ✅  ALL STEPS PASSED — YouGile sync works end-to-end')
  } else {
    console.log(` ❌  ${failures} CHECK(S) FAILED — see output above`)
  }
  console.log('========================================================')
  process.exit(failures === 0 ? 0 : 1)
}

main().catch(async (e) => {
  console.error('\n💥 FATAL:', e.stack || e.message || e)
  // try cleanup even on fatal
  for (const pid of createdProjectIds) {
    try { await call(`/projects/${pid}`, TOKEN, 'DELETE') } catch {}
  }
  process.exit(1)
})
