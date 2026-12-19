import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as yg from '../src/yougile.js'

/**
 * Mock fetch for the YouGile API client. Each test sets up `fetchMock` to
 * return canned responses, so we can assert the client sends the right URLs,
 * methods, headers, and bodies without touching the network.
 */
function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
  }
}

function makeFetchMock(routes) {
  // routes: [{ match: (url, opts) => bool, respond: (url, opts) => {body, status} }]
  return vi.fn(async (url, opts = {}) => {
    for (const r of routes) {
      if (r.match(url, opts)) {
        const { body, status = 200 } = r.respond(url, opts)
        return jsonResponse(body, status)
      }
    }
    throw new Error(`Unexpected fetch: ${opts.method || 'GET'} ${url}`)
  })
}

let originalFetch

beforeEach(() => {
  originalFetch = global.fetch
})

afterEach(() => {
  global.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('YouGile API client', () => {
  describe('getCompanies', () => {
    it('POSTs credentials to /auth/companies and returns parsed companies', async () => {
      global.fetch = makeFetchMock([{
        match: (u, o) => u.endsWith('/auth/companies') && o.method === 'POST',
        respond: (u, o) => ({
          body: { content: [
            { id: 'c1', name: 'Acme' },
            { id: 'c2', name: 'Umbrella' },
          ]},
        }),
      }])

      const companies = await yg.getCompanies('me@example.com', 'pw')

      expect(global.fetch).toHaveBeenCalledTimes(1)
      const [url, opts] = global.fetch.mock.calls[0]
      expect(url).toContain('/auth/companies')
      expect(opts.method).toBe('POST')
      expect(JSON.parse(opts.body)).toEqual({ login: 'me@example.com', password: 'pw' })
      expect(companies).toEqual([
        { id: 'c1', name: 'Acme' },
        { id: 'c2', name: 'Umbrella' },
      ])
    })

    it('throws on a non-200 response', async () => {
      global.fetch = makeFetchMock([{
        match: u => u.endsWith('/auth/companies'),
        respond: () => ({ body: { error: 'bad credentials' }, status: 401 }),
      }])
      await expect(yg.getCompanies('x', 'y')).rejects.toThrow('bad credentials')
    })
  })

  describe('createKey', () => {
    it('POSTs login+password+companyId and returns the key', async () => {
      global.fetch = makeFetchMock([{
        match: (u, o) => u.endsWith('/auth/keys') && o.method === 'POST',
        respond: (u, o) => ({ body: { key: 'YG-12345' } }),
      }])
      const key = await yg.createKey('login', 'pw', 'company-1')
      expect(key).toBe('YG-12345')
      const body = JSON.parse(global.fetch.mock.calls[0][1].body)
      expect(body).toEqual({ login: 'login', password: 'pw', companyId: 'company-1' })
    })
  })

  describe('listProjects', () => {
    it('GETs /projects and maps the response', async () => {
      global.fetch = makeFetchMock([{
        match: u => u.includes('/projects?'),
        respond: () => ({ body: { content: [{ id: 'p1', title: 'ProjA' }] } }),
      }])
      const projects = await yg.listProjects('tok')
      const [url, opts] = global.fetch.mock.calls[0]
      expect(opts.headers.Authorization).toBe('Bearer tok')
      expect(projects).toEqual([{ id: 'p1', title: 'ProjA' }])
    })
  })

  describe('createProject', () => {
    it('POSTs the title and returns the new id', async () => {
      global.fetch = makeFetchMock([{
        match: (u, o) => u.endsWith('/projects') && o.method === 'POST',
        respond: (u, o) => ({ body: { id: 'new-proj' } }),
      }])
      const id = await yg.createProject('tok', 'My Project')
      expect(id).toBe('new-proj')
      expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ title: 'My Project' })
    })
  })

  describe('listTasks', () => {
    it('GETs tasks filtered by columnId', async () => {
      global.fetch = makeFetchMock([{
        match: u => u.includes('/tasks?'),
        respond: () => ({ body: { content: [
          { id: 't1', title: 'Task 1', description: 'desc 1' },
          { id: 't2', title: 'Task 2', description: '' },
        ]}}),
      }])
      const tasks = await yg.listTasks('tok', 'col-99')
      const url = global.fetch.mock.calls[0][0]
      expect(url).toContain('columnId=col-99')
      expect(tasks).toHaveLength(2)
      expect(tasks[0]).toMatchObject({ id: 't1', title: 'Task 1', description: 'desc 1' })
      expect(tasks[1].description).toBe('') // defaults to empty string
    })
  })

  describe('getTask', () => {
    it('GETs /tasks/{id}', async () => {
      global.fetch = makeFetchMock([{
        match: u => u.includes('/tasks/t-42'),
        respond: () => ({ body: { id: 't-42', title: 'Foo', description: 'bar' } }),
      }])
      const task = await yg.getTask('tok', 't-42')
      expect(task).toEqual({ id: 't-42', title: 'Foo', description: 'bar' })
    })
  })

  describe('createTask', () => {
    it('POSTs title + columnId + description, returns the new id', async () => {
      global.fetch = makeFetchMock([{
        match: (u, o) => u.endsWith('/tasks') && o.method === 'POST',
        respond: (u, o) => ({ body: { id: 'new-task' } }),
      }])
      const id = await yg.createTask('tok', 'col-1', 'My Note', '# body')
      expect(id).toBe('new-task')
      expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({
        title: 'My Note', columnId: 'col-1', description: '# body',
      })
    })
  })

  describe('updateTask', () => {
    it('PUTs to /tasks/{id} with title + description', async () => {
      global.fetch = makeFetchMock([{
        match: (u, o) => u.includes('/tasks/t-9') && o.method === 'PUT',
        respond: () => ({ body: {} }),
      }])
      await yg.updateTask('tok', 't-9', 'New Title', 'new body')
      const [url, opts] = global.fetch.mock.calls[0]
      expect(opts.method).toBe('PUT')
      expect(JSON.parse(opts.body)).toEqual({ title: 'New Title', description: 'new body' })
    })
  })

  describe('ensureContainer', () => {
    it('creates project + board + column when none exist, returns column id', async () => {
      let createdProject = false, createdBoard = false
      global.fetch = makeFetchMock([
        // projects list starts empty
        { match: u => u.includes('/projects?'), respond: () => ({ body: { content: [] } }) },
        // create project
        {
          match: (u, o) => u.endsWith('/projects') && o.method === 'POST',
          respond: () => { createdProject = true; return { body: { id: 'proj-new' } } },
        },
        // boards list empty first, then populated after we "create" one
        {
          match: u => u.includes('/boards?'),
          respond: () => ({ body: { content: createdProject && createdBoard ? [{ id: 'b1', title: 'Notes' }] : [] } }),
        },
        // create board
        {
          match: (u, o) => u.endsWith('/boards') && o.method === 'POST',
          respond: () => { createdBoard = true; return { body: { id: 'b-new' } } },
        },
        // columns empty first
        {
          match: u => u.includes('/columns?'),
          respond: () => ({ body: { content: [] } }),
        },
        // create column
        {
          match: (u, o) => u.endsWith('/columns') && o.method === 'POST',
          respond: () => ({ body: { id: 'col-new' } }),
        },
      ])

      const columnId = await yg.ensureContainer('tok')
      expect(columnId).toBe('col-new')
      expect(createdProject).toBe(true)
      expect(createdBoard).toBe(true)
    })

    it('reuses the existing project/board/column when present', async () => {
      const calls = []
      global.fetch = vi.fn(async (url, opts = {}) => {
        calls.push(`${opts.method || 'GET'} ${url}`)
        if (url.includes('/projects?')) {
          return jsonResponse({ content: [{ id: 'p-exist', title: 'Obsidian Notes' }] })
        }
        if (url.includes('/boards?')) {
          return jsonResponse({ content: [{ id: 'b-exist', title: 'Notes' }] })
        }
        if (url.includes('/columns?')) {
          return jsonResponse({ content: [{ id: 'c-exist', title: 'Notes' }] })
        }
        throw new Error(`unexpected ${opts.method} ${url}`)
      })

      const columnId = await yg.ensureContainer('tok')
      expect(columnId).toBe('c-exist')
      // No POSTs should have happened
      expect(calls.every(c => c.startsWith('GET '))).toBe(true)
    })
  })

  describe('error handling', () => {
    it('throws with the API error message when present', async () => {
      global.fetch = makeFetchMock([{
        match: u => u.includes('/tasks/'),
        respond: () => ({ body: { error: 'task not found' }, status: 404 }),
      }])
      await expect(yg.getTask('tok', 'missing')).rejects.toThrow('task not found')
    })

    it('falls back to "HTTP <status>" when no message field', async () => {
      global.fetch = makeFetchMock([{
        match: u => u.includes('/tasks/'),
        respond: () => ({ body: {}, status: 500 }),
      }])
      await expect(yg.getTask('tok', 'x')).rejects.toThrow('HTTP 500')
    })
  })
})


describe('storage-specific YouGile container', () => {
  it('uses the requested project instead of the default mirror', async () => {
    global.fetch = makeFetchMock([
      { match: u => u.includes('/projects?'), respond: () => ({ body: { content: [{ id: 'default', title: 'Obsidian Notes' }, { id: 'scoped', title: 'Obsidian Notes - abc' }] } }) },
      { match: u => u.includes('/boards?projectId=scoped'), respond: () => ({ body: { content: [{ id: 'board', title: 'Notes' }] } }) },
      { match: u => u.includes('/columns?boardId=board'), respond: () => ({ body: { content: [{ id: 'column', title: 'Notes' }] } }) },
    ])
    expect(await yg.ensureContainer('token', 'Obsidian Notes - abc')).toBe('column')
  })
})
