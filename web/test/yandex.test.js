import { afterEach, describe, expect, it, vi } from 'vitest'
import * as yandex from '../src/yandex.js'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body }
}

describe('Yandex Disk client robustness', () => {
  it('reads every page of a directory using offset and total', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async url => {
      const u = new URL(url)
      const offset = Number(u.searchParams.get('offset') || 0)
      calls.push({ offset, limit: u.searchParams.get('limit'), path: u.searchParams.get('path') })
      if (offset === 0) return jsonResponse({ _embedded: { total: 3, items: [{ name: 'a', path: 'disk/root/a', type: 'dir' }, { name: 'b', path: 'disk/root/b.md', type: 'file' }] } })
      return jsonResponse({ _embedded: { total: 3, items: [{ name: 'c', path: 'disk/root/c.md', type: 'file' }] } })
    }))
    const items = await yandex.listDirectory('tok', 'disk/root')
    expect(items.map(i => i.name)).toEqual(['a', 'b', 'c'])
    expect(calls.map(c => c.offset)).toEqual([0, 2])
    expect(calls[0]).toMatchObject({ limit: '200', path: 'disk/root' })
  })

  it('stops when a short page arrives and total is absent', async () => {
    let requests = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      requests++
      return jsonResponse({ _embedded: { items: [{ name: 'only', type: 'file' }] } })
    }))
    const items = await yandex.listDirectory('tok', 'root')
    expect(items).toHaveLength(1)
    expect(requests).toBe(1)
  })

  it('returns null for missing resources and propagates server errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'DiskNotFoundError', message: 'not found' }, 404)))
    expect(await yandex.getResourceOrNull('tok', 'x')).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'InternalError', message: 'boom' }, 500)))
    await expect(yandex.getResourceOrNull('tok', 'x')).rejects.toMatchObject({ status: 500, uncertain: true })
  })

  it('creates missing folders, ignores already-existing folders and rejects a file occupying the path', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const u = new URL(url)
      calls.push({ method: opts.method, path: u.searchParams.get('path') })
      if (u.searchParams.get('path') === 'root/A' && opts.method === 'GET') return jsonResponse({ error: 'DiskNotFoundError', message: 'not found' }, 404)
      if (u.searchParams.get('path') === 'root/A') return jsonResponse({}, 201)
      if (u.searchParams.get('path') === 'root/A/B' && opts.method === 'GET') return jsonResponse({ type: 'dir' })
      return jsonResponse({ type: 'dir' })
    }))
    await yandex.ensureFolder('tok', 'root/A/B')
    expect(calls).toEqual([
      { method: 'GET', path: 'root' },
      { method: 'GET', path: 'root/A' },
      { method: 'PUT', path: 'root/A' },
      { method: 'GET', path: 'root/A/B' },
    ])
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      if (opts.method === 'GET') return jsonResponse({ type: 'file' })
      return jsonResponse({})
    }))
    await expect(yandex.ensureFolder('tok', 'root/occupied')).rejects.toThrow(/занят файлом/)
  })

  it('waits for asynchronous move operations until success', async () => {
    const calls = []
    let polls = 0
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const u = new URL(url)
      calls.push(`${opts.method} ${u.pathname}${u.search}`)
      if (u.pathname === '/v1/disk/resources/move') {
        return jsonResponse({ href: 'https://cloud-api.yandex.net/v1/disk/operations/abc?x=1' })
      }
      if (u.pathname === '/v1/disk/operations/abc') {
        polls++
        return jsonResponse({ status: polls === 1 ? 'in-progress' : 'success' })
      }
      return jsonResponse({})
    }))
    await yandex.transferResource('tok', 'disk/a', 'disk/b', false, { pollIntervalMs: 1, maxAttempts: 5 })
    expect(polls).toBe(2)
    expect(calls[0]).toContain('/v1/disk/resources/move')
    expect(calls[0]).toContain('overwrite=false')
  })

  it('reports unknown operation status and polling network errors as uncertain without blind retry', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ href: 'https://cloud-api.yandex.net/v1/disk/operations/op' })))
    await expect(yandex.transferResource('tok', 'a', 'b')).rejects.toMatchObject({ uncertain: true, unknownStatus: true })
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ href: 'https://evil.example/v1/disk/operations/op' })))
    await expect(yandex.transferResource('tok', 'a', 'b')).rejects.toMatchObject({ uncertain: true, badHref: true })
  })

  it('rejects external operation hrefs and flags conflicts/network drops', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      calls++
      if (opts.method === 'POST') return jsonResponse({ error: 'DiskPathExistsError', message: 'exists' }, 409)
      return jsonResponse({})
    }))
    await expect(yandex.transferResource('tok', 'a', 'b')).rejects.toMatchObject({ conflict: true })
    expect(calls).toBe(1)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await expect(yandex.transferResource('tok', 'a', 'b')).rejects.toMatchObject({ network: true, uncertain: true })
  })

  it('reports failed operations as errors and requires the exact status set', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ href: 'https://cloud-api.yandex.net/v1/disk/operations/op' })))
    await expect(yandex.waitForOperation('tok', 'https://cloud-api.yandex.net/v1/disk/operations/op', { maxAttempts: 1 })).rejects.toMatchObject({ unknownStatus: true })
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ status: 'failed', error: 'boom' })))
    await expect(yandex.waitForOperation('tok', 'https://cloud-api.yandex.net/v1/disk/operations/op', { maxAttempts: 2 })).rejects.toMatchObject({ operationFailed: true })
  })
})
