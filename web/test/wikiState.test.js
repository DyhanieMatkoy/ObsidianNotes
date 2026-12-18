import { beforeEach, describe, it, expect, vi } from 'vitest'
const context = vi.hoisted(() => ({ adapter: null, folder: true, settings: {} }))
vi.mock('../src/project.js', () => ({ getAdapter: () => context.adapter, isProjectOpen: () => context.folder, project: { rootName: 'Проект' } }))
vi.mock('../src/storage.js', () => ({ getSettings: () => context.settings, saveSettings: value => { context.settings = value } }))
import { loadWikiState, saveWikiState, renameWikiPage } from '../src/wikiState.js'
describe('persistent wiki identity', () => {
  beforeEach(() => { context.folder = true; context.settings = {} })
  it('stores the identity alongside the project and preserves page ID during rename', async () => {
    let file
    context.adapter = {
      readFile: async () => { if (!file) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return file },
      writeFile: vi.fn(async (_path, content) => { file = content }),
    }
    const state = await loadWikiState()
    state.pages['old.md'] = { id: crypto.randomUUID() }
    await saveWikiState(state)
    await renameWikiPage('old.md', 'new.md')
    const loaded = await loadWikiState()
    expect(loaded.id).toBe(state.id)
    expect(loaded.pages['new.md'].id).toBe(state.pages['old.md'].id)
    expect(loaded.pages['old.md']).toBeUndefined()
    expect(context.adapter.writeFile.mock.calls[0][0]).toBe('.obsidian-notes-wiki.json')
  })
  it('does not replace IDs when the network fails or a sidecar is corrupt', async () => {
    context.adapter = { readFile: async () => { throw Object.assign(new Error('Network failed'), { status: 503 }) } }
    await expect(loadWikiState()).rejects.toThrow('Network failed')
    context.adapter.readFile = async () => '{broken'
    await expect(loadWikiState()).rejects.toThrow()
    context.adapter.readFile = async () => JSON.stringify({ version: 1, id: crypto.randomUUID(), pages: [] })
    await expect(loadWikiState()).rejects.toThrow('Некорректный')
  })
  it('keeps vault wiki settings in the active profile settings', async () => {
    context.folder = false
    const state = await loadWikiState()
    await saveWikiState(state)
    expect((await loadWikiState()).id).toBe(state.id)
  })
})
