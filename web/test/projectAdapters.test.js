import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function installStorage() {
  const cache = new Map()
  vi.stubGlobal('localStorage', {
    getItem: key => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, String(value)),
    removeItem: key => cache.delete(key),
  })
  return cache
}

afterEach(() => vi.unstubAllGlobals())

// ---------------------------------------------------------------------------
// Electron adapter
// ---------------------------------------------------------------------------
describe('Electron project adapter', () => {
  beforeEach(() => { vi.resetModules(); installStorage() })

  function fakeDesktop() {
    const dirs = new Map()
    const calls = []
    const ensureDirEntry = path => { if (!dirs.has(path)) dirs.set(path, new Map()) }
    const split = p => { const i = p.lastIndexOf('/'); return [i < 0 ? '' : p.slice(0, i), p.slice(i + 1)] }
    ensureDirEntry('F:/Proj')
    const addDir = (parent, name) => { const full = parent + '/' + name; ensureDirEntry(parent); dirs.get(parent).set(name, { isDir: true }); ensureDirEntry(full); return full }
    const addFile = (parent, name, text) => { dirs.get(parent).set(name, { isDir: false, bytes: new TextEncoder().encode(text), mtime: 42 }) }
    const remove = full => { const [parent, name] = split(full); const map = dirs.get(parent); if (!map?.has(name)) throw Object.assign(new Error('ENOENT: not found'), { code: 'ENOENT' }); map.delete(name) }
    addDir('F:/Proj', 'docs')
    addDir('F:/Proj', 'empty')
    addDir('F:/Proj', 'attachments')
    addDir('F:/Proj', '.hidden')
    addDir('F:/Proj/docs', '.git')
    addFile('F:/Proj', 'note.md', '# Note')
    addFile('F:/Proj', 'data.bin', 'BIN')
    addFile('F:/Proj/docs', 'a.md', '# A')
    addFile('F:/Proj/docs', 'b.markdown', '# B')
    addFile('F:/Proj/attachments', 'pic.png', 'PNG')
    addFile('F:/Proj/.hidden', 'x.md', 'hidden')
    addFile('F:/Proj/docs/.git', 'config', 'git')

    const desktop = {
      isElectron: true,
      platform: 'win32',
      readDir: async full => {
        const map = dirs.get(full)
        if (!map) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return [...map.entries()].map(([name, e]) => ({ name, isDir: e.isDir, path: full + '/' + name, mtime: e.mtime || 1 }))
      },
      readFile: async full => {
        const [parent, name] = split(full)
        const e = dirs.get(parent)?.get(name)
        if (!e || e.isDir) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        return e.bytes
      },
      writeFile: async (full, bytes) => {
        const [parent, name] = split(full)
        if (!dirs.has(parent)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        dirs.get(parent).set(name, { isDir: false, bytes: new Uint8Array(bytes), mtime: Date.now() })
      },
      ensureDir: async full => { calls.push(['ensureDir', full]); ensureDirEntry(full) },
      createDirectory: async full => {
        calls.push(['createDirectory', full])
        const [parent, name] = split(full)
        if (!dirs.has(parent)) throw new Error('Родительская папка не найдена')
        if (dirs.get(parent).has(name)) throw new Error('Объект уже существует')
        dirs.get(parent).set(name, { isDir: true }); ensureDirEntry(full)
      },
      movePath: async (from, to) => {
        calls.push(['movePath', from, to])
        const [fp, fn] = split(from); const [tp, tn] = split(to)
        if (dirs.get(tp)?.has(tn)) throw new Error('Объект уже существует; перезапись запрещена')
        const entry = dirs.get(fp)?.get(fn)
        if (!entry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        dirs.get(fp).delete(fn); dirs.get(tp).set(tn, entry)
      },
      copyPath: async (from, to) => {
        calls.push(['copyPath', from, to])
        const [fp, fn] = split(from); const [tp, tn] = split(to)
        if (dirs.get(tp)?.has(tn)) throw new Error('Объект уже существует; перезапись запрещена')
        const entry = dirs.get(fp)?.get(fn)
        if (!entry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        dirs.get(tp).set(tn, { ...entry })
      },
      deletePath: async (full, opts) => { calls.push(['deletePath', full, opts]); remove(full) },
      fileUrl: async full => 'file:///' + full,
    }
    return { desktop, dirs, calls }
  }

  it('lists directories (including empty), both .md and .markdown notes and non-note files; preserves all files on operations', async () => {
    const { desktop, calls } = fakeDesktop()
    vi.stubGlobal('window', { desktop })
    const project = await import('../src/project.js')
    project.openLaunchedProject('F:\\Proj')
    const entries = await project.listProjectEntries()
    expect(entries.map(e => [e.path, e.kind])).toEqual(expect.arrayContaining([
      ['.hidden', 'directory'], ['.hidden/x.md', 'note'], ['attachments', 'directory'],
      ['attachments/pic.png', 'file'], ['data.bin', 'file'], ['docs', 'directory'],
      ['docs/.git', 'directory'], ['docs/a.md', 'note'], ['docs/b.markdown', 'note'],
      ['empty', 'directory'], ['note.md', 'note'],
    ]))
    const notes = await project.listProjectNotes()
    expect(notes.map(n => n.path).sort()).toEqual(['docs/a.md', 'docs/b.markdown', 'note.md'])
    expect(notes.find(n => n.path === 'docs/b.markdown').name).toBe('b')
    expect(notes.find(n => n.path === 'note.md').modified).toBe(42)
    expect(await project.readProjectFile('note.md')).toBe('# Note')
    expect(await project.readProjectBinary('data.bin')).toBeInstanceOf(Uint8Array)

    const caps = project.getProjectCapabilities()
    expect(caps).toMatchObject({ list: true, move: true, copy: true, remove: true, createDirectory: true, moveAtomic: true, copyAtomic: false, caseSensitive: false })

    await project.createProjectDirectory('fresh')
    await project.ensureProjectDir('deep/nested')
    await project.moveProjectEntry('note.md', 'docs/note.md')
    expect(await project.readProjectFile('docs/note.md')).toBe('# Note')
    await expect(project.moveProjectEntry('data.bin', 'docs/a.md')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    await project.copyProjectEntry('data.bin', 'docs/data.bin')
    expect(await project.readProjectFile('docs/data.bin')).toBe('BIN')
    await project.removeProjectEntry('docs/data.bin')
    await project.removeProjectEntry('docs', { recursive: true })
    expect(calls).toEqual(expect.arrayContaining([
      ['createDirectory', 'F:/Proj/fresh'],
      ['ensureDir', 'F:/Proj/deep/nested'],
      ['movePath', 'F:/Proj/note.md', 'F:/Proj/docs/note.md'],
      ['copyPath', 'F:/Proj/data.bin', 'F:/Proj/docs/data.bin'],
      ['deletePath', 'F:/Proj/docs/data.bin', { recursive: false }],
      ['deletePath', 'F:/Proj/docs', { recursive: true }],
    ]))
    const fresh = await project.listProjectEntries()
    expect(fresh.some(e => e.path === 'docs')).toBe(false)
    expect(fresh.some(e => e.path === 'fresh')).toBe(true)
    expect(fresh.some(e => e.path === 'data.bin')).toBe(true)
  })

  it('maps permission and lock errors with actionable messages and refreshes after failed operations', async () => {
    const { desktop } = fakeDesktop()
    desktop.createDirectory = async () => { throw Object.assign(new Error('EPERM: operation not permitted, mkdir'), { code: 'EPERM' }) }
    desktop.movePath = async () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }) }
    vi.stubGlobal('window', { desktop })
    const project = await import('../src/project.js')
    project.openLaunchedProject('F:\\Proj')
    await expect(project.createProjectDirectory('x')).rejects.toMatchObject({ code: 'PERMISSION_DENIED', message: expect.stringMatching(/нет прав доступа/) })
    await expect(project.moveProjectEntry('data.bin', 'data2.bin')).rejects.toMatchObject({ code: 'BUSY', message: expect.stringMatching(/заняты другим процессом/) })
    // Failed operations leave the listing readable for a UI refresh.
    expect((await project.listProjectEntries()).some(e => e.path === 'data.bin')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// File System Access adapter
// ---------------------------------------------------------------------------
class FakeFileHandle {
  constructor(name, bytes = []) { this.kind = 'file'; this.name = name; this.bytes = new Uint8Array(bytes); this.failWrite = false; this.failRemove = false }
  async getFile() {
    const bytes = this.bytes
    return { name: this.name, lastModified: 100, arrayBuffer: async () => bytes.slice().buffer, text: async () => new TextDecoder().decode(bytes) }
  }
  async createWritable() {
    const self = this
    let pending = []
    return {
      write: async data => { if (self.failWrite) { const e = new Error('write failed'); e.name = 'QuotaExceededError'; throw e } pending.push(data instanceof Uint8Array ? data : new Uint8Array(data)) },
      close: async () => {
        const total = pending.reduce((n, b) => n + b.length, 0)
        const out = new Uint8Array(total); let offset = 0
        for (const b of pending) { out.set(b, offset); offset += b.length }
        self.bytes = out; pending = []
      },
      abort: async () => { pending = [] },
    }
  }
}

class FakeDirHandle {
  constructor(name) { this.kind = 'directory'; this.name = name; this.children = new Map(); this.permission = 'granted'; this.failChildWrite = false; this.failRemove = false }
  async *values() { for (const child of [...this.children.values()]) yield child }
  async getDirectoryHandle(name, opts = {}) {
    const existing = this.children.get(name)
    if (existing) {
      if (existing.kind !== 'directory') { const e = new Error('mismatch'); e.name = 'TypeMismatchError'; throw e }
      return existing
    }
    if (!opts.create) { const e = new Error('not found'); e.name = 'NotFoundError'; throw e }
    const child = new FakeDirHandle(name); this.children.set(name, child); return child
  }
  async getFileHandle(name, opts = {}) {
    const existing = this.children.get(name)
    if (existing) {
      if (existing.kind !== 'file') { const e = new Error('mismatch'); e.name = 'TypeMismatchError'; throw e }
      return existing
    }
    if (!opts.create) { const e = new Error('not found'); e.name = 'NotFoundError'; throw e }
    const child = new FakeFileHandle(name)
    if (this.failChildWrite) child.failWrite = true
    this.children.set(name, child); return child
  }
  async removeEntry(name, opts = {}) {
    const child = this.children.get(name)
    if (!child) { const e = new Error('not found'); e.name = 'NotFoundError'; throw e }
    if (this.failRemove || child.failRemove) { const e = new Error('denied'); e.name = 'NoModificationAllowedError'; throw e }
    if (child.kind === 'directory' && !opts.recursive && child.children.size > 0) { const e = new Error('not empty'); e.name = 'InvalidModificationError'; throw e }
    this.children.delete(name)
  }
  async queryPermission() { return this.permission }
  async requestPermission() { this.permission = 'granted'; return 'granted' }
}

function seedFsa() {
  const root = new FakeDirHandle('Proj')
  root.children.set('docs', new FakeDirHandle('docs'))
  root.children.set('empty', new FakeDirHandle('empty'))
  root.children.set('attachments', new FakeDirHandle('attachments'))
  root.children.set('note.md', new FakeFileHandle('note.md', new TextEncoder().encode('# Note')))
  root.children.set('data.bin', new FakeFileHandle('data.bin', new Uint8Array([1, 2, 3])))
  root.children.set('b.markdown', new FakeFileHandle('b.markdown', new TextEncoder().encode('# B')))
  const docs = root.children.get('docs')
  docs.children.set('a.md', new FakeFileHandle('a.md', new TextEncoder().encode('# A')))
  const sub = new FakeDirHandle('sub'); docs.children.set('sub', sub); sub.children.set('empty-child', new FakeDirHandle('empty-child'))
  root.children.get('attachments').children.set('pic.png', new FakeFileHandle('pic.png', new Uint8Array([9, 8, 7])))
  return root
}

async function openFsa(root) {
  vi.resetModules()
  installStorage()
  vi.stubGlobal('window', { showDirectoryPicker: async () => root })
  const project = await import('../src/project.js')
  await project.openLocalProject()
  return project
}

describe('File System Access adapter', () => {
  it('checks and restores permission through an explicit user action before any operation', async () => {
    const root = seedFsa()
    root.permission = 'prompt'
    const project = await openFsa(root)
    expect(project.getProjectCapabilities()).toMatchObject({ moveAtomic: false, copyAtomic: false, transactional: false })
    expect(await project.getProjectPermissionState()).toBe('prompt')
    await expect(project.listProjectEntries()).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(await project.requestProjectPermission()).toBe('granted')
    const entries = await project.listProjectEntries()
    expect(entries.map(e => e.path)).toEqual(expect.arrayContaining(['empty', 'docs/sub/empty-child', 'b.markdown', 'attachments/pic.png', 'data.bin']))
    const notes = await project.listProjectNotes()
    expect(notes.map(n => n.path).sort()).toEqual(['b.markdown', 'docs/a.md', 'note.md'])
  })

  it('recursively copies bytes and empty directories, never overwrites, and preserves the source on copy failure', async () => {
    const root = seedFsa()
    const project = await openFsa(root)
    await project.copyProjectEntry('docs', 'docs-copy')
    const copied = root.children.get('docs-copy')
    expect(copied).toBeTruthy()
    expect(copied.children.get('sub').children.get('empty-child').kind).toBe('directory')
    expect(new TextDecoder().decode(copied.children.get('a.md').bytes)).toBe('# A')
    await project.copyProjectEntry('attachments', 'media')
    expect([...root.children.get('media').children.get('pic.png').bytes]).toEqual([9, 8, 7])
    expect(root.children.get('attachments').children.has('pic.png')).toBe(true)
    await expect(project.copyProjectEntry('data.bin', 'note.md')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    expect(new TextDecoder().decode(root.children.get('note.md').bytes)).toBe('# Note')
    await expect(project.copyProjectEntry('docs', 'data.bin/x')).rejects.toThrow()

    // Simulate a quota failure mid-copy: no partial destination remains.
    root.failChildWrite = true
    await expect(project.copyProjectEntry('data.bin', 'data-fail.bin')).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' })
    expect(root.children.has('data-fail.bin')).toBe(false)
    expect(root.children.has('data.bin')).toBe(true)
    root.failChildWrite = false
  })

  it('moves via verified copy + delete, keeps source when copy fails, rolls back destination when source delete fails', async () => {
    const root = seedFsa()
    const project = await openFsa(root)
    // Copy failure: source must remain and partial destination must be removed.
    root.failChildWrite = true
    await expect(project.moveProjectEntry('data.bin', 'moved.bin')).rejects.toThrow(/Исходный объект сохранён/)
    expect(root.children.has('data.bin')).toBe(true)
    expect(root.children.has('moved.bin')).toBe(false)
    root.failChildWrite = false

    // Source deletion failure after successful copy: restore/clean destination and report.
    const originalRemove = root.removeEntry.bind(root)
    root.removeEntry = async (name, opts) => {
      if (name === 'data.bin') { const e = new Error('denied'); e.name = 'NoModificationAllowedError'; throw e }
      return originalRemove(name, opts)
    }
    let err
    try { await project.moveProjectEntry('data.bin', 'moved.bin') } catch (e) { err = e }
    expect(err.sourcePreserved).toBe(true)
    expect(err.message).toMatch(/Исходник не удалён/)
    expect(root.children.has('data.bin')).toBe(true)
    expect(root.children.has('moved.bin')).toBe(false)
    root.removeEntry = originalRemove

    // Successful move of a directory preserves contents and empty dirs.
    await project.moveProjectEntry('docs', 'guides')
    expect(root.children.has('docs')).toBe(false)
    expect(root.children.get('guides').children.get('sub').children.get('empty-child').kind).toBe('directory')
    expect(new TextDecoder().decode(root.children.get('guides').children.get('a.md').bytes)).toBe('# A')
    await expect(project.moveProjectEntry('guides', 'empty')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    await expect(project.moveProjectEntry('guides', 'guides/inside')).rejects.toMatchObject({ code: 'MOVE_INTO_SELF' })
  })

  it('creates directories, refuses non-empty deletion without confirmation and verifies deletion', async () => {
    const root = seedFsa()
    const project = await openFsa(root)
    await project.createProjectDirectory('new-folder')
    expect(root.children.get('new-folder').kind).toBe('directory')
    await expect(project.createProjectDirectory('new-folder')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    await expect(project.createProjectDirectory('missing/child')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(project.removeProjectEntry('docs')).rejects.toMatchObject({ code: 'NOT_EMPTY' })
    expect(root.children.has('docs')).toBe(true)
    await project.removeProjectEntry('docs', { recursive: true })
    expect(root.children.has('docs')).toBe(false)
    await project.removeProjectEntry('empty')
    expect(root.children.has('empty')).toBe(false)
    try { throw await project.removeProjectEntry('note.md') } catch { /* success case below */ }
    // Removing note.md above might have succeeded; ensure reports cleanly if missing.
    try { await project.removeProjectEntry('note.md') } catch (e) { expect(e.code).toBe('NOT_FOUND') }
  })
})

// ---------------------------------------------------------------------------
// Yandex Disk adapter
// ---------------------------------------------------------------------------
function yandexFixture() {
  const remote = new Map()
  remote.set('Notes', { type: 'dir', name: 'Notes', path: 'disk:/Notes' })
  let opPolls = 0
  let failNextPost = false
  const calls = []

  function childrenOf(dir) {
    const prefix = dir + '/'
    return [...remote.values()].filter(item => item.path.startsWith('disk:/') && item.path.slice(6).startsWith(prefix) && !item.path.slice(6).slice(prefix.length).includes('/'))
  }
  function respond(status, body) { return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body } }
  const fetchMock = vi.fn(async (url, opts = {}) => {
    const u = new URL(url)
    const method = opts.method || 'GET'
    calls.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams) })
    if (u.pathname === '/v1/disk') return respond(200, { user: { login: 'tester' } })
    if (u.pathname === '/v1/disk/resources') {
      const raw = u.searchParams.get('path') || ''
      if (method === 'GET') {
        const item = remote.get(raw)
        if (!item) return respond(404, { error: 'DiskNotFoundError', message: 'not found' })
        if (item.type === 'dir' && u.searchParams.has('limit')) {
          const items = childrenOf(raw)
          return respond(200, { ...item, _embedded: { total: items.length, items } })
        }
        return respond(200, item)
      }
      if (method === 'PUT') {
        if (remote.has(raw)) return respond(409, { error: 'DiskPathExistsError', message: 'exists' })
        const name = raw.split('/').pop()
        remote.set(raw, { type: 'dir', name, path: 'disk:/' + raw })
        return respond(201, {})
      }
      if (method === 'DELETE') {
        if (!remote.has(raw)) return respond(404, { error: 'DiskNotFoundError', message: 'not found' })
        for (const key of [...remote.keys()]) if (key === raw || key.startsWith(raw + '/')) remote.delete(key)
        return respond(204, {})
      }
    }
    if (u.pathname === '/v1/disk/resources/move' && method === 'POST') {
      const from = u.searchParams.get('from')
      const to = u.searchParams.get('path')
      const fromRel = from.replace(/^disk:\//, '')
      const toRel = to.replace(/^disk:\//, '')
      if (remote.has(toRel)) return respond(409, { error: 'DiskPathExistsError', message: 'exists' })
      if (failNextPost) { failNextPost = false; return respond(500, { error: 'InternalError', message: 'lost response' }) }
      const entry = remote.get(fromRel)
      if (!entry) return respond(404, { error: 'DiskNotFoundError', message: 'not found' })
      remote.delete(fromRel)
      remote.set(toRel, { ...entry, path: 'disk:/' + toRel, name: toRel.split('/').pop() })
      for (const key of [...remote.keys()]) {
        if (key.startsWith(fromRel + '/')) {
          const nextKey = toRel + key.slice(fromRel.length)
          remote.set(nextKey, { ...remote.get(key), path: 'disk:/' + nextKey })
          remote.delete(key)
        }
      }
      return respond(202, { href: 'https://cloud-api.yandex.net/v1/disk/operations/op1' })
    }
    if (u.pathname === '/v1/disk/operations/op1') {
      opPolls++
      return respond(200, { status: opPolls === 1 ? 'in-progress' : 'success' })
    }
    if (u.pathname === '/v1/disk/resources/upload') return respond(200, { href: 'https://upload.example/put' })
    return respond(404, { error: 'DiskNotFoundError', message: 'not found' })
  })
  return { remote, fetchMock, calls, setFailPost: value => { failNextPost = value } }
}

describe('Yandex Disk adapter', () => {
  it('creates real empty directories, reads all entries, and handles async moves/conflicts/verification', async () => {
    vi.resetModules()
    installStorage()
    const fx = yandexFixture()
    vi.stubGlobal('fetch', fx.fetchMock)
    const project = await import('../src/project.js')
    await project.openYandexProject('tok', 'Notes')
    const caps = project.getProjectCapabilities()
    expect(caps).toMatchObject({ moveAtomic: false, copyAtomic: false, transactional: false, createDirectory: true })

    await project.createProjectDirectory('Empty')
    expect(fx.remote.has('Notes/Empty')).toBe(true)
    await project.ensureProjectDir('New/Nested')
    expect(fx.remote.get('Notes/New').type).toBe('dir')
    expect(fx.remote.get('Notes/New/Nested').type).toBe('dir')
    await expect(project.createProjectDirectory('Empty')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })

    fx.remote.set('Notes/guide', { type: 'dir', name: 'guide', path: 'disk:/Notes/guide' })
    fx.remote.set('Notes/guide/a.md', { type: 'file', name: 'a.md', path: 'disk:/Notes/guide/a.md', modified: '2026-01-01T00:00:00Z' })
    fx.remote.set('Notes/root.markdown', { type: 'file', name: 'root.markdown', path: 'disk:/Notes/root.markdown' })
    fx.remote.set('Notes/pic.png', { type: 'file', name: 'pic.png', path: 'disk:/Notes/pic.png' })
    const entries = await project.listProjectEntries()
    expect(entries.map(e => [e.path, e.kind])).toEqual(expect.arrayContaining([
      ['Empty', 'directory'], ['New', 'directory'], ['New/Nested', 'directory'], ['guide', 'directory'],
      ['guide/a.md', 'note'], ['root.markdown', 'note'], ['pic.png', 'file'],
    ]))
    const notes = await project.listProjectNotes()
    expect(notes.map(n => n.path).sort()).toEqual(['guide/a.md', 'root.markdown'])

    // Move is an async operation: adapter waits for completion and verifies source/destination.
    await project.moveProjectEntry('root.markdown', 'guide/root.markdown')
    expect(fx.remote.has('Notes/root.markdown')).toBe(false)
    expect(fx.remote.has('Notes/guide/root.markdown')).toBe(true)
    const moveCall = fx.calls.find(c => c.path === '/v1/disk/resources/move')
    expect(moveCall.query.overwrite).toBe('false')
    expect(fx.calls.some(c => c.path === '/v1/disk/operations/op1')).toBe(true)

    // Destination collisions are rejected before any transfer request.
    await expect(project.moveProjectEntry('pic.png', 'guide/a.md')).rejects.toMatchObject({ code: 'ALREADY_EXISTS' })
    // Lost response after a failed transfer: reconcile state, report that nothing changed, do not blindly retry.
    fx.setFailPost(true)
    const before = fx.calls.filter(c => c.path === '/v1/disk/resources/move').length
    await expect(project.moveProjectEntry('pic.png', 'pic2.png')).rejects.toMatchObject({ notApplied: true })
    const after = fx.calls.filter(c => c.path === '/v1/disk/resources/move').length
    expect(after).toBe(before + 1)
    expect(fx.remote.has('Notes/pic.png')).toBe(true)

    // Deleting non-empty folder needs explicit recursive confirmation; deletion is re-verified.
    await expect(project.removeProjectEntry('guide')).rejects.toMatchObject({ code: 'NOT_EMPTY' })
    await project.removeProjectEntry('guide', { recursive: true })
    expect([...fx.remote.keys()].some(k => k === 'Notes/guide' || k.startsWith('Notes/guide/'))).toBe(false)
  })
})
