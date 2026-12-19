import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as api from '../src/sshSyncApi.js'

/** Same fetch-mock harness style as yougile.test.js. */
function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(JSON.stringify(body)),
  }
}

function makeFetchMock(routes) {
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

beforeEach(() => { originalFetch = global.fetch })
afterEach(() => { global.fetch = originalFetch; vi.restoreAllMocks() })

describe('normalizeBaseUrl', () => {
  it('trims whitespace and trailing slashes', () => {
    expect(api.normalizeBaseUrl(' https://abitek.su/ ')).toBe('https://abitek.su')
    expect(api.normalizeBaseUrl('http://host:8787///')).toBe('http://host:8787')
    expect(api.normalizeBaseUrl('')).toBe('')
  })
})

describe('sshSyncApi HTTP client', () => {
  it('health sends the bearer token', async () => {
    global.fetch = makeFetchMock([{
      match: (u, o) => u.endsWith('/api/health'),
      respond: () => ({ body: { ok: true } }),
    }])
    const out = await api.health('https://abitek.su/', 'tok123')
    expect(out).toEqual({ ok: true })
    const [url, opts] = global.fetch.mock.calls[0]
    expect(url).toBe('https://abitek.su/api/health')
    expect(opts.headers['Authorization']).toBe('Bearer tok123')
  })

  it('listNotes returns the array (tombstones included)', async () => {
    const notes = [
      { id: 'a', name: 'A', content: 'x', deleted: false },
      { id: 'b', name: 'B', content: '', deleted: true },
    ]
    global.fetch = makeFetchMock([{
      match: (u) => u.endsWith('/api/notes'),
      respond: () => ({ body: notes }),
    }])
    expect(await api.listNotes('https://s', 't')).toEqual(notes)
  })

  it('listNotes accepts { notes: [...] } wrapping', async () => {
    global.fetch = makeFetchMock([{
      match: (u) => u.endsWith('/api/notes'),
      respond: () => ({ body: { notes: [{ id: 'a' }] } }),
    }])
    expect(await api.listNotes('https://s', 't')).toEqual([{ id: 'a' }])
  })

  it('putNote PUTs the synced fields and encodes the id', async () => {
    global.fetch = makeFetchMock([{
      match: (u, o) => o.method === 'PUT' && u.includes('/api/notes/n%2F1'),
      respond: () => ({ body: { ok: true } }),
    }])
    await api.putNote('https://s', 't', {
      id: 'n/1', name: 'N', content: 'C', format: 'md', folder: 'F',
      created: 5, modified: 6, junkField: 'ignored',
    })
    const [url, opts] = global.fetch.mock.calls[0]
    expect(url).toBe('https://s/api/notes/n%2F1')
    expect(opts.method).toBe('PUT')
    expect(opts.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(opts.body)).toEqual({
      name: 'N', content: 'C', format: 'md', folder: 'F', created: 5, modified: 6,
    })
  })

  it('deleteNote sends DELETE for the id', async () => {
    global.fetch = makeFetchMock([{
      match: (u, o) => o.method === 'DELETE' && u.endsWith('/api/notes/x'),
      respond: () => ({ body: { ok: true } }),
    }])
    await api.deleteNote('https://s', 't', 'x')
    expect(global.fetch.mock.calls[0][1].method).toBe('DELETE')
  })

  it('surfaces the server error message on failure', async () => {
    global.fetch = makeFetchMock([{
      match: (u) => u.endsWith('/api/notes'),
      respond: () => ({ body: { error: 'bad token' }, status: 401 }),
    }])
    await expect(api.listNotes('https://s', 'wrong')).rejects.toThrow('bad token')
  })

  it('lists and replaces the explicit folder list, and exposes HTTP 404 for old servers', async () => {
    const calls = []
    global.fetch = vi.fn(async (url, opts = {}) => {
      calls.push({ url, method: opts.method, body: opts.body })
      if (url.startsWith('https://s') && url.endsWith('/api/folders') && (opts.method || 'GET') === 'GET') {
        return jsonResponse({ folders: ['Empty', 'A/Sub'] })
      }
      if (url.startsWith('https://s') && url.endsWith('/api/folders') && opts.method === 'PUT') {
        return jsonResponse({ ok: true, folders: 2 })
      }
      return jsonResponse({ error: 'Not found' }, 404)
    })
    expect(await api.listFolders('https://s/', 't')).toEqual(['Empty', 'A/Sub'])
    await api.putFolders('https://s', 't', ['Empty', 'B/Empty'])
    expect(calls[1].method).toBe('PUT')
    expect(JSON.parse(calls[1].body)).toEqual({ folders: ['Empty', 'B/Empty'] })
    expect(calls[1].url).toBe('https://s/api/folders')
    await expect(api.listFolders('https://old', 't')).rejects.toMatchObject({ status: 404, message: 'Not found' })
  })
})
