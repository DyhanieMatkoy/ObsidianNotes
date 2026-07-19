/**
 * YouGile API v2 client for two-way task sync.
 * Docs: https://yougile.com/api-v2
 * Auth: Authorization: Bearer <key>
 * Mapping: note → task (title = note name, description = full markdown body)
 */

const BASE = 'https://yougile.com/api-v2'

export async function call(path, token, method = 'GET', body = null) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }
  }
  if (token) opts.headers['Authorization'] = `Bearer ${token}`
  if (body) opts.body = JSON.stringify(body)
  const res = await fetch(`${BASE}${path}`, opts)
  const raw = await res.text()
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try { msg = JSON.parse(raw).error || msg } catch {}
    throw new Error(msg)
  }
  return raw ? JSON.parse(raw) : {}
}

export async function getCompanies(login, password) {
  const data = await call('/auth/companies', null, 'POST', { login, password })
  return (data.content || data.companies || []).map(c => ({ id: c.id, name: c.name || c.title }))
}

export async function createKey(login, password, companyId) {
  const data = await call('/auth/keys', null, 'POST', { login, password, companyId })
  return data.key
}

export async function listProjects(token) {
  const data = await call('/projects?limit=1000', token)
  return (data.content || []).map(p => ({ id: p.id, title: p.title }))
}

/** Fetch all boards for a project. */
export async function listBoards(token, projectId) {
  const data = await call(`/boards?projectId=${projectId}&limit=1000`, token)
  return (data.content || []).map(b => ({ id: b.id, title: b.title }))
}

/** Fetch all columns for a board. */
export async function listColumns(token, boardId) {
  const data = await call(`/columns?boardId=${boardId}&limit=1000`, token)
  return (data.content || []).map(c => ({ id: c.id, title: c.title }))
}

/** Fetch all tasks across all columns of a project (used for project import). */
export async function listTasksForProject(token, projectId) {
  const boards = await listBoards(token, projectId)
  const result = []
  for (const board of boards) {
    const columns = await listColumns(token, board.id)
    for (const column of columns) {
      const tasks = await listTasks(token, column.id)
      for (const t of tasks) {
        result.push({
          ...t,
          boardTitle: board.title,
          columnTitle: column.title,
          boardId: board.id,
          columnId: column.id,
        })
      }
    }
  }
  return result
}

export async function createProject(token, title) {
  const data = await call('/projects', token, 'POST', { title })
  return data.id
}

export async function ensureContainer(token) {
  const projTitle = 'Obsidian Notes'
  let projects = await listProjects(token)
  let project = projects.find(p => p.title === projTitle)
  if (!project) {
    const id = await createProject(token, projTitle)
    project = { id, title: projTitle }
  }
  // board — YouGile API uses `projectId` (with the Id suffix), NOT `project`
  const boardsData = await call(`/boards?projectId=${project.id}&limit=1000`, token)
  let board = (boardsData.content || []).find(b => b.title === 'Notes')
  if (!board) {
    const bd = await call('/boards', token, 'POST', { title: 'Notes', projectId: project.id })
    board = { id: bd.id, title: 'Notes' }
  }
  // column — same: `boardId`, NOT `board`
  const colsData = await call(`/columns?boardId=${board.id}&limit=1000`, token)
  let column = (colsData.content || []).find(c => c.title === 'Notes')
  if (!column) {
    const cd = await call('/columns', token, 'POST', { title: 'Notes', boardId: board.id })
    column = { id: cd.id, title: 'Notes' }
  }
  return column.id
}

export async function listTasks(token, columnId) {
  const data = await call(`/tasks?columnId=${columnId}&limit=1000`, token)
  return (data.content || []).map(t => ({ id: t.id, title: t.title, description: t.description || '', updatedAt: t.updatedAt }))
}

export async function getTask(token, id) {
  return call(`/tasks/${id}`, token)
}

export async function createTask(token, columnId, title, description) {
  const data = await call('/tasks', token, 'POST', { title, columnId, description })
  return data.id
}

export async function updateTask(token, id, title, description) {
  await call(`/tasks/${id}`, token, 'PUT', { title, description })
}
